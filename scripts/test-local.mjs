// Run test workloads against a disposable loopback-only replica set. Never load backend/.env.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

export async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'exit');
  child.kill();
  const cutoff = setTimeout(() => child.kill('SIGKILL'), 10000).unref();
  await closed.finally(() => clearTimeout(cutoff));
}

export async function isolatedDatabase(run) {
  const cached = join(homedir(), '.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6');
  const executable = process.env.MONGOD_BIN || (process.platform === 'darwin' && process.arch === 'arm64' && existsSync(cached) ? cached : 'mongod');
  const host = '127.0.0.1:' + await freePort();
  const directory = await mkdtemp(join(tmpdir(), 'juee-qa-'));
  const mongo = spawn(executable, ['--bind_ip', '127.0.0.1', '--port', host.split(':')[1],
    '--replSet', 'posQA', '--dbpath', directory, '--logpath', join(directory, 'mongo.log'),
    ...(process.platform === 'win32' ? [] : ['--nounixsocket'])], { stdio: 'ignore' });
  const client = new mongoose.mongo.MongoClient('mongodb://' + host + '/admin?directConnection=true', { serverSelectionTimeoutMS: 5000 });
  try {
    await once(mongo, 'spawn');
    const admin = client.db('admin');
    const options = await admin.command({ getCmdLineOpts: 1 });
    if (options.parsed.storage.dbPath !== directory) throw new Error('Unexpected database directory');
    await admin.command({ replSetInitiate: { _id: 'posQA', members: [{ _id: 0, host }] } });
    for (let i = 0; i < 50; i++) {
      if ((await admin.command({ hello: 1 })).isWritablePrimary) {
        return await run('mongodb://' + host + '/pos_qa_test?replicaSet=posQA');
      }
      await delay(200);
    }
    throw new Error('Test replica set did not elect a primary');
  } finally {
    await client.close();
    await stop(mongo);
    await rm(directory, { recursive: true, force: true });
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  await isolatedDatabase(async url => {
    const cwd = fileURLToPath(new URL('../backend/', import.meta.url));
    const { readdir } = await import('node:fs/promises');
    const files = (await readdir(join(cwd, 'test'))).filter(f => f.endsWith('.integration.ts'));
    if (!files.length) throw new Error('Missing integration tests');
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1',
      ...files.map(f => join('test', f))], { cwd, stdio: 'inherit',
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEST_DATABASE_URL: url } });
    const [code] = await once(child, 'exit');
    process.exitCode = code ?? 1;
  });
}
