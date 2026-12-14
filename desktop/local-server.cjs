'use strict';

const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { closeSync, openSync } = require('node:fs');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { MongoClient } = require('mongoose').mongo;
const next = require('next');
const { installMongoRuntime } = require('./mongo-runtime.cjs');
const { systemEnvironment } = require('./system-environment.cjs');

const host = '127.0.0.1';
const replica = 'jueeDesktop';
const database = 'juee_desktop';
const controlDatabase = 'juee_desktop_control';
const restoredDatabase = /^juee_desktop_r_[a-f0-9]{24}$/;
const project = path.resolve(__dirname, '..');
const root = path.resolve(process.argv[3] || project);
const data = process.argv[2];
if (!data || !path.isAbsolute(data)) throw new Error('Cần đường dẫn tuyệt đối tới thư mục dữ liệu JUEE POS.');

const installedApi = path.join(root, 'backend', 'dist', 'main.js');
const random = () => randomBytes(32).toString('hex');
const androidRuntime = process.env.JUEE_ANDROID_RUNTIME;
const androidLibraries = process.env.JUEE_ANDROID_LIBRARIES;
const viewKey = process.env.JUEE_ANDROID_VIEW_KEY;
if (androidRuntime && (!androidLibraries || !/^[a-f0-9]{64}$/.test(viewKey ?? ''))) {
  throw new Error('Thiếu cấu hình dữ liệu cục bộ Android.');
}
function report(type, value) {
  if (process.connected) process.send({ type, value }, () => {});
  else if (!process.send) console.log(`${type}: ${value}`);
}
let mongo, api, web, dbUri, stopping;

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port, exclusive: true }, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function privateSettings() {
  const file = path.join(data, 'settings.json');
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const webSocket = http.createServer();
    const webPort = await listen(webSocket);
    const mongoPort = await freePort().finally(() => webSocket.close());
    const settings = { jwtSecret: random(), databasePassword: random(), mongoPort, webPort };
    await writeFile(file, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    return settings;
  }
}

async function awaitReady(check, child, message, attempts = 100) {
  for (let count = 0; count < attempts && !stopping; count++) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) break;
    if (await check()) return;
    await delay(250);
  }
  throw new Error(message);
}

function start(command, args, options, log) {
  const fd = openSync(log, 'w', 0o600);
  try {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', fd, fd] });
    child.on('error', error => report('diagnostic', error.code || 'spawn failed'));
    return child;
  } finally {
    closeSync(fd);
  }
}

async function clientCommand(uri, command) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 900, connectTimeoutMS: 900 });
  try {
    return await client.db('admin').command(command, { timeoutMS: 1600 });
  } finally {
    await client.close();
  }
}

async function startMongo(settings) {
  const directory = path.join(data, 'database');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (androidRuntime) {
    // A filesystem socket inside the app's own directory keeps the database outside Android's shared loopback ports.
    const socketPath = path.join(data, 'mongo.sock');
    const guest = path.join(androidRuntime, 'guest');
    const address = `mongodb://${encodeURIComponent(socketPath)}`;
    dbUri = `${address}/${database}?replicaSet=${replica}&directConnection=true`;
    const anonymous = `${address}/?directConnection=true`;
    mongo = start(path.join(androidLibraries, 'libjuee_qemu.so'), [
      '-L', guest, '-E', `LD_LIBRARY_PATH=${path.join(guest, 'lib')}`, '-E', 'GLIBC_TUNABLES=glibc.pthread.rseq=0',
      path.join(androidLibraries, 'libjuee_mongo.so'), '--dbpath', directory, '--bind_ip', socketPath,
      '--nounixsocket', '--replSet', replica, '--wiredTigerCacheSizeGB', '0.25', '--quiet',
    ], { cwd: data }, path.join(data, 'mongo.log'));
    let hello;
    await awaitReady(async () => {
      hello = await clientCommand(anonymous, { hello: 1 }).catch(() => undefined);
      return !!hello;
    }, mongo, 'Chưa mở được cơ sở dữ liệu trên Android.');
    if (!hello.setName) await clientCommand(anonymous, { replSetInitiate: { _id: replica, members: [{ _id: 0, host: socketPath }] } });
    await awaitReady(() => clientCommand(anonymous, { hello: 1 }).then(result => result.isWritablePrimary).catch(() => false),
      mongo, 'Cơ sở dữ liệu Android chưa sẵn sàng ghi.');
    return;
  }
  const binary = await installMongoRuntime(data, value => report('status', value));
  const keyFile = path.join(data, 'mongo-key');
  await writeFile(keyFile, random(), { mode: 0o600, flag: 'wx' }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const checkPort = http.createServer();
  await listen(checkPort, settings.mongoPort);
  await new Promise(resolve => checkPort.close(resolve));

  mongo = start(binary, ['--dbpath', directory, '--bind_ip', host, '--port', String(settings.mongoPort),
    '--replSet', replica, '--keyFile', keyFile, '--quiet'], { cwd: data }, path.join(data, 'mongo.log'));
  const anonymous = `mongodb://${host}:${settings.mongoPort}/?directConnection=true`;
  let hello;
  await awaitReady(async () => {
    hello = await clientCommand(anonymous, { hello: 1 }).catch(() => undefined);
    return !!hello;
  }, mongo, 'Cơ sở dữ liệu trên máy chưa khởi động. Xem tệp mongo.log trong thư mục dữ liệu.');
  if (!hello.setName) {
    await clientCommand(anonymous, { replSetInitiate: { _id: replica,
      members: [{ _id: 0, host: `localhost:${settings.mongoPort}` }] } });
  }
  await awaitReady(() => clientCommand(anonymous, { hello: 1 }).then(result => result.isWritablePrimary).catch(() => false),
    mongo, 'Cơ sở dữ liệu chưa sẵn sàng ghi dữ liệu.');

  dbUri = `mongodb://jueeLocal:${settings.databasePassword}@${host}:${settings.mongoPort}/${database}?authSource=admin&replicaSet=${replica}&directConnection=true`;
  try {
    await clientCommand(dbUri, { ping: 1 });
  } catch (error) {
    if (error.code !== 18) throw error;
    await clientCommand(anonymous, { createUser: 'jueeLocal', pwd: settings.databasePassword, roles: ['root'] });
    await clientCommand(dbUri, { ping: 1 });
  }
}

function apiProxy(req, res, endpoint) {
  const upstream = http.request({ ...endpoint, method: req.method, path: req.url, headers: req.headers }, response => {
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ message: 'Máy chủ JUEE POS trên máy chưa sẵn sàng.' }));
  });
  res.once('close', () => upstream.destroy());
  req.pipe(upstream);
}

async function stop() {
  if (!stopping) stopping = (async () => {
    web?.close();
    web?.closeAllConnections();
    if (api?.exitCode === null && !api.signalCode) {
      api.kill();
      await Promise.race([once(api, 'exit'), delay(2500)]).catch(() => {});
    }
    if (mongo?.exitCode === null && !mongo.signalCode) {
      if (dbUri) await clientCommand(dbUri, { shutdown: 1, timeoutSecs: 4 }).catch(() => {});
      if (mongo.exitCode === null && !mongo.signalCode) {
        const exited = once(mongo, 'exit').catch(() => {});
        await Promise.race([exited, delay(3500)]);
        if (mongo.exitCode === null && !mongo.signalCode) mongo.kill();
        await Promise.race([exited, delay(1500)]);
      }
    }
  })();
  await stopping;
}

async function main() {
  await mkdir(data, { recursive: true, mode: 0o700 });
  const settings = await privateSettings();
  report('status', 'Đang mở dữ liệu lưu trên máy…');
  await startMongo(settings);
  if (stopping) return;

  const frontend = next({ dev: false, dir: path.join(root, 'frontend'), quiet: true });
  const handler = frontend.getRequestHandler();
  const apiEndpoint = androidRuntime ? { socketPath: path.join(data, 'api.sock') } : { host, port: await freePort() };
  let origin;
  let ready = false;
  web = http.createServer((req, res) => {
    if (req.headers.host !== origin?.host || (viewKey && !req.headers.cookie?.split(';').some(cookie => cookie.trim() === 'juee-app=' + viewKey))) {
      res.writeHead(403).end();
      return;
    }
    if (!ready) {
      res.writeHead(503).end();
      return;
    }
    if (/^\/(?:gioi-thieu|juee-site)(?:[/?]|$)/i.test(req.url ?? '')) {
      res.writeHead(404).end();
      return;
    }
    if (/^\/api\/v1(?:[/?]|$)/.test(req.url ?? '')) {
      if (req.headers.origin && req.headers.origin !== origin.origin) {
        res.writeHead(403).end();
        return;
      }
      apiProxy(req, res, apiEndpoint);
      return;
    }
    void handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  origin = new URL(`http://${host}:${await listen(web, settings.webPort)}`);
  report('status', 'Đang mở quầy bán hàng…');
  const controlClient = new MongoClient(dbUri, { serverSelectionTimeoutMS: 3000 });
  try {
    const control = controlClient.db(controlDatabase).collection('Datastore');
    const workspace = await control.findOne({ _id: 'workspace' });
    const active = restoredDatabase.test(workspace?.active) ? workspace.active : database;
    const pending = workspace?.pending;
    const restore = pending?.from === active && restoredDatabase.test(pending?.database);
    async function launch(target) {
      const uri = new URL(dbUri);
      uri.pathname = '/' + target;
      if (apiEndpoint.socketPath) await rm(apiEndpoint.socketPath, { force: true });
      // The Android Node binary's default CA directory belongs to Termux.
      const apiArgs = androidRuntime ? ['--use-bundled-ca', installedApi] : [installedApi];
      api = start(process.execPath, apiArgs, { cwd: data, env: {
        ...systemEnvironment(), NODE_ENV: 'production', JUEE_LOCAL_DESKTOP: 'true', BIND_HOST: host,
        ...(apiEndpoint.socketPath ? { JUEE_LOCAL_API_SOCKET: apiEndpoint.socketPath } : { PORT: String(apiEndpoint.port) }),
        WEB_ORIGIN: origin.origin, MONGODB_URI: uri.href, JWT_SECRET: settings.jwtSecret,
      } }, path.join(data, 'api.log'));
      await awaitReady(() => new Promise(resolve => {
        const request = http.get({ ...apiEndpoint, path: '/api/v1/health', signal: AbortSignal.timeout(2000) }, response => {
          response.resume();
          resolve(response.statusCode === 200);
        });
        request.on('error', () => resolve(false));
      }), api, 'Máy chủ bán hàng chưa khởi động. Xem tệp api.log trong thư mục dữ liệu.');
    }
    if (restore) {
      try {
        await launch(pending.database);
        await control.updateOne({ _id: 'workspace', 'pending.database': pending.database }, {
          $set: { active: pending.database, previous: active,
            ...(pending.backup && { lastBackup: { ...pending.backup, database: pending.database } }),
            ...(workspace.automatic?.database === active && { 'automatic.database': pending.database }) },
          $unset: { pending: '', backupAttempt: '', 'automatic.lastError': '' },
        });
      } catch (error) {
        if (stopping) throw error;
        if (api?.exitCode === null && !api.signalCode) {
          const exited = once(api, 'exit');
          api.kill();
          await exited;
        }
        await control.updateOne({ _id: 'workspace', 'pending.database': pending.database }, { $unset: { pending: '' } });
        await launch(active);
        report('diagnostic', 'Chưa mở được bản khôi phục. Ứng dụng đang dùng dữ liệu cũ.');
      }
    } else await launch(active);
    await frontend.prepare();
  } finally {
    await controlClient.close();
  }
  if (stopping) return;
  ready = true;
  report('ready', origin.origin);
  for (const child of [mongo, api]) {
    child.once('exit', () => {
      if (!stopping) {
        report('failed', 'Máy chủ trên máy đã dừng. Hãy mở lại JUEE POS để tiếp tục.');
        void stop().finally(() => process.exit(1));
      }
    });
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'disconnect']) {
  process.on(signal, () => void stop().finally(() => process.exit()));
}
void main().catch(error => {
  report('failed', error.message);
  if (error.cause) report('diagnostic', error.cause.code || error.cause.message);
  void stop().finally(() => process.exit(1));
});
