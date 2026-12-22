import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, globSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const desktop = path.dirname(fileURLToPath(import.meta.url));
const project = path.dirname(desktop);
const output = path.join(desktop, 'dist');
const cache = process.env.JUEE_DESKTOP_CACHE || path.join(homedir(), '.cache', 'juee-pos-desktop');
const electronVersion = '45.7.0';
const edition = process.env.JUEE_VERSION || '0.2.8';
if (!/^\d+\.\d+\.\d+$/.test(edition)) throw new Error('Expected JUEE_VERSION in x.y.z format');
const title = 'JUEE POS Offline';
const configurations = {
  mac: { platform: 'darwin', arch: 'arm64', checksum: '6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3' },
  win: { platform: 'win32', arch: 'x64', checksum: '911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82' },
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (exit ${result.status})`);
}

async function hash(filename) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(filename)) digest.update(bytes);
  return digest.digest('hex');
}

async function getElectron(config) {
  const filename = `electron-v${electronVersion}-${config.platform}-${config.arch}.zip`;
  const destination = path.join(cache, filename);
  if (await stat(destination).catch(() => undefined)) {
    if (await hash(destination) === config.checksum) return destination;
    throw new Error(`SHA-256 mismatch for ${destination}`);
  }
  const partial = destination + '.partial';
  try {
    const response = await fetch(`https://github.com/electron/electron/releases/download/v${electronVersion}/${filename}`,
      { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error('Electron download failed.');
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { flags: 'wx' }));
    if (await hash(partial) !== config.checksum) throw new Error('Electron download failed its SHA-256 check.');
    await rename(partial, destination);
    return destination;
  } finally {
    await rm(partial, { force: true });
  }
}

async function runtimePackages(packages) {
  const packageName = relative => relative.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
  const build = path.join(project, 'frontend', '.next');
  const backend = JSON.parse(await readFile(path.join(project, 'backend', 'package.json'), 'utf8'));
  const traceRoots = new Set();
  for (const file of globSync('**/*.nft.json', { cwd: build, exclude: ['cache'] })) {
    const { files } = JSON.parse(await readFile(path.join(build, file), 'utf8'));
    for (const entry of files) {
      const name = packageName(entry);
      if (name) traceRoots.add(name);
    }
  }
  if (!traceRoots.has('next')) throw new Error('Missing Next.js runtime traces. Rebuild the desktop frontend.');
  const included = new Set();
  const roots = new Set([...Object.keys(backend.dependencies), ...traceRoots]);
  for (const name of roots) {
    // The production server consumes the built output and JavaScript runtime helpers.
    if (name.startsWith('@next/swc-') && !traceRoots.has(name)) continue;
    const manifest = await readFile(path.join(packages, name, 'package.json'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!manifest) continue;
    included.add(name);
    const dependencies = JSON.parse(manifest);
    for (const child of Object.keys({ ...dependencies.dependencies, ...dependencies.optionalDependencies, ...dependencies.peerDependencies })) {
      roots.add(child);
    }
  }
  return included;
}

async function trimWindowsResources(bundle) {
  const locales = path.join(bundle, 'locales');
  const available = new Set(['en-US.pak', 'en-GB.pak', 'vi.pak']);
  for (const file of await readdir(locales)) {
    if (file.endsWith('.pak') && !available.has(file)) await rm(path.join(locales, file));
  }
  await rm(path.join(bundle, 'resources', 'default_app.asar'), { force: true });
}

async function copyApp(destination, target, config, dependencyRoot) {
  await mkdir(destination, { recursive: true });
  const packages = path.join(dependencyRoot, 'node_modules');
  const included = await runtimePackages(packages);
  await cp(packages, path.join(destination, 'node_modules'), {
    recursive: true,
    filter(file) {
      const parts = path.relative(packages, file).split(path.sep).filter(Boolean);
      if (!parts.length || (parts.length === 1 && parts[0].startsWith('@'))) return true;
      const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
      return included.has(name) && (name !== 'argon2' || parts[1] !== 'prebuilds' || !parts[2] ||
        parts[2] === `${config.platform}-${config.arch}`);
    },
  });
  for (const name of ['main.cjs', 'local-server.cjs', 'mongo-runtime.cjs', 'system-environment.cjs', 'startup.html']) {
    await copyFile(path.join(desktop, name), path.join(destination, name));
  }
  await copyFile(path.join(project, 'website', 'src', 'assets', 'mark.png'), path.join(destination, 'mark.png'));
  await copyFile(path.join(project, 'frontend', 'src', 'app', 'favicon.ico'), path.join(destination, 'mark.ico'));
  await mkdir(path.join(destination, 'backend'));
  await mkdir(path.join(destination, 'backend', 'scripts'));
  await copyFile(path.join(project, 'backend', 'scripts', 'database-backup.mjs'),
    path.join(destination, 'backend', 'scripts', 'database-backup.mjs'));
  await mkdir(path.join(destination, 'frontend'));
  await cp(path.join(project, 'backend', 'dist'), path.join(destination, 'backend', 'dist'), { recursive: true });
  for (const name of ['public', '.next', 'next.config.mjs', 'package.json']) {
    const from = path.join(project, 'frontend', name);
    const excluded = name === 'public' ? ['gioi-thieu', 'juee-site'] : name === '.next' ? ['cache'] : [];
    await cp(from, path.join(destination, 'frontend', name), {
      recursive: true, filter: file => !excluded.includes(path.relative(from, file).split(path.sep)[0]),
    });
  }
  await writeFile(path.join(destination, 'package.json'), JSON.stringify({
    name: 'juee-pos-offline', productName: title, version: edition, private: true, main: './main.cjs',
  }));
  const sharp = path.join(destination, 'node_modules', '@img', `sharp-${config.platform}-${config.arch}`);
  const argon = path.join(destination, 'node_modules', 'argon2', 'prebuilds', `${config.platform}-${config.arch}`);
  await Promise.all([stat(sharp), stat(argon)]).catch(() => { throw new Error(`Missing native libraries for ${target}`); });
}

async function packageMac(stage, archive, config, deps) {
  const disk = path.join(stage, 'disk');
  await mkdir(disk);
  run('ditto', ['-x', '-k', archive, disk]);
  const bundle = path.join(disk, title + '.app');
  await rename(path.join(disk, 'Electron.app'), bundle);
  const contents = path.join(bundle, 'Contents');
  await copyApp(path.join(contents, 'Resources', 'app'), 'mac', config, deps);
  const info = path.join(contents, 'Info.plist');
  for (const [key, value] of Object.entries({
    CFBundleName: title, CFBundleDisplayName: title, CFBundleIdentifier: 'vn.juee.pos.offline',
    CFBundleShortVersionString: edition, CFBundleVersion: edition,
    NSCameraUsageDescription: 'JUEE POS dùng camera để quét mã vạch, mã QR và chấm công.',
  })) {
    const exists = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, info]).status === 0;
    run('/usr/libexec/PlistBuddy', ['-c', exists ? `Set :${key} ${value}` : `Add :${key} string ${value}`, info]);
  }
  const icon = path.join(stage, 'JUEE.iconset');
  await mkdir(icon);
  for (const size of [16, 32, 128, 256, 512]) {
    run('sips', ['-z', String(size), String(size), path.join(contents, 'Resources', 'app', 'mark.png'),
      '--out', path.join(icon, `icon_${size}x${size}.png`)], { stdio: 'ignore' });
    run('sips', ['-z', String(size * 2), String(size * 2), path.join(contents, 'Resources', 'app', 'mark.png'),
      '--out', path.join(icon, `icon_${size}x${size}@2x.png`)], { stdio: 'ignore' });
  }
  run('iconutil', ['-c', 'icns', icon, '-o', path.join(contents, 'Resources', 'electron.icns')]);
  run('codesign', ['--force', '--deep', '--sign', '-', bundle]);
  run('codesign', ['--verify', '--deep', '--strict', bundle]);
  await symlink('/Applications', path.join(disk, 'Applications'));
  const result = path.join(output, 'JUEE-POS-Offline-macOS-arm64.dmg');
  run('hdiutil', ['create', '-ov', '-fs', 'APFS', '-format', 'UDZO', '-volname', title, '-srcfolder', disk, result]);
  run('hdiutil', ['verify', result]);
  return result;
}

async function packageWindows(stage, archive, config, deps) {
  const bundle = path.join(stage, title);
  await mkdir(bundle);
  run('unzip', ['-q', archive, '-d', bundle]);
  await rename(path.join(bundle, 'electron.exe'), path.join(bundle, title + '.exe'));
  await trimWindowsResources(bundle);
  await copyApp(path.join(bundle, 'resources', 'app'), 'win', config, deps);
  const installer = 'Cai dat JUEE POS.cmd';
  await cp(path.join(desktop, 'install-windows.cmd'), path.join(stage, installer));
  const result = path.join(output, 'JUEE-POS-Offline-Windows-x64.zip');
  const zipped = path.join(stage, 'distribution.zip');
  run('zip', ['-q', '-9', '-r', zipped, title, installer], { cwd: stage });
  await rename(zipped, result);
  run('unzip', ['-tq', result]);
  return result;
}

async function packageTarget(target, stage) {
  const config = configurations[target];
  const archive = await getElectron(config);
  const deps = path.join(stage, 'dependencies');
  for (const name of ['backend', 'frontend']) {
    await mkdir(path.join(deps, name), { recursive: true });
    await copyFile(path.join(project, name, 'package.json'), path.join(deps, name, 'package.json'));
  }
  for (const file of ['package.json', 'package-lock.json']) await copyFile(path.join(project, file), path.join(deps, file));
  run('npm', ['ci', '--omit=dev', `--os=${config.platform}`, `--cpu=${config.arch}`, '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: deps });
  return target === 'mac' ? packageMac(stage, archive, config, deps) : packageWindows(stage, archive, config, deps);
}

const targets = process.argv.slice(2).filter(arg => arg !== '--skip-build');
if (!targets.length || targets.some(target => !Object.hasOwn(configurations, target))) {
  throw new Error('Usage: node desktop/package.mjs mac win [--skip-build]');
}
await mkdir(output, { recursive: true });
await mkdir(cache, { recursive: true });
if (!process.argv.includes('--skip-build')) {
  run('npm', ['run', 'build:api'], { cwd: project });
  run('npm', ['run', 'build:web'], { cwd: project, env: {
    ...process.env, API_ORIGIN: 'http://127.0.0.1:5000', NETLIFY: 'false', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_JUEE_LOCAL_DESKTOP: 'true',
  } });
}
const homeRoute = JSON.parse(await readFile(path.join(project, 'frontend', '.next', 'server', 'app', 'index.meta'), 'utf8'));
if (homeRoute.status !== 307 || homeRoute.headers?.location !== '/dashboard') {
  throw new Error('The desktop package requires a frontend built with NEXT_PUBLIC_JUEE_LOCAL_DESKTOP=true.');
}
for (const target of new Set(targets)) {
  const stage = await mkdtemp(path.join(output, '.stage-'));
  try {
    console.log(await packageTarget(target, stage));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
