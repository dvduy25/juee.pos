import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { globSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length !== 4) {
  throw new Error('Dùng: node android/pack-runtime.mjs <project đã build> <bộ engine ARM64> <thư viện Node Android> <đầu ra>');
}
const [build, engine, mobile, output] = args.map(value => path.resolve(value));
const stage = await mkdtemp(path.join(tmpdir(), 'juee-android-program-'));
const addon = '@node-rs/argon2-android-arm64';
const mobileMods = path.join(mobile, 'node_modules');
const assets = path.join(output, 'assets');
const native = path.join(output, 'lib', 'arm64-v8a');

async function copyDirectory(from, to, excluded = []) {
  await cp(from, to, { recursive: true, dereference: true, filter: file =>
    !excluded.includes(path.relative(from, file).split(path.sep)[0]) });
}

async function copyDependencies() {
  const readPackage = async file => JSON.parse(await readFile(file, 'utf8'));
  const backend = await readPackage(path.join(build, 'backend', 'package.json'));
  const nextBuild = path.join(build, 'frontend', '.next');
  const traced = new Set();
  for (const file of globSync('**/*.nft.json', { cwd: nextBuild, exclude: ['cache'] })) {
    const { files } = await readPackage(path.join(nextBuild, file));
    for (const entry of files) {
      const name = entry.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
      if (name) traced.add(name);
    }
  }
  if (!traced.has('next')) throw new Error('Thiếu danh sách thư viện máy chủ Next.js. Hãy dựng lại giao diện Android.');
  // Client libraries are already in the compiled web assets.
  const pending = new Set([...Object.keys(backend.dependencies), ...traced]);
  pending.add('@img/sharp-wasm32');
  const included = new Set();
  while (pending.size) {
    const name = pending.values().next().value;
    pending.delete(name);
    if (included.has(name) || name === 'argon2' || /^@(?:img|next)\/(?:sharp-|swc-)/.test(name) && name !== '@img/sharp-wasm32') continue;
    const workspaceMods = [path.join(build, 'node_modules'), path.join(build, 'frontend', 'node_modules')];
    const vendor = name.startsWith('@img/sharp-wasm32') || name.startsWith('@emnapi/');
    const candidates = vendor ? [mobileMods, ...workspaceMods] : [...workspaceMods, mobileMods];
    let directory, manifest;
    for (const root of candidates) {
      directory = path.join(root, name);
      manifest = await readPackage(path.join(directory, 'package.json')).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (manifest) break;
    }
    if (!manifest) continue;
    included.add(name);
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      pending.add(dependency);
    }
    await copyDirectory(directory, path.join(stage, 'node_modules', name), ['test', 'tests', '.github']);
  }

  const argon = path.join(stage, 'node_modules', 'argon2');
  await mkdir(argon, { recursive: true });
  await writeFile(path.join(argon, 'index.js'), `'use strict';
const binding = { exports: {} };
process.dlopen(binding, process.env.JUEE_ANDROID_ARGON2);
const { hash, verify } = binding.exports;
exports.hash = input => hash(input, { algorithm: 2, memoryCost: 65536, timeCost: 3, parallelism: 4, outputLen: 32 });
exports.verify = (encoded, input) => verify(encoded, input);
`);
}

try {
  await Promise.all([mkdir(assets, { recursive: true }), mkdir(native, { recursive: true })]);
  await copyDirectory(path.join(engine, 'lib', 'arm64-v8a'), native);
  await cp(path.join(engine, 'assets', 'juee-runtime-links.txt'), path.join(assets, 'juee-runtime-links.txt'));
  await copyDirectory(path.join(engine, 'notices'), path.join(assets, 'licenses')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  await cp(path.join(mobileMods, addon, 'argon2.android-arm64.node'), path.join(native, 'libjuee_argon2.so'));
  for (const file of ['libjuee_native_node.so', 'libjuee_qemu.so', 'libjuee_mongo.so', 'libjuee_argon2.so']) {
    if (!(await lstat(path.join(native, file))).isFile()) throw new Error(`Thiếu thư viện ${file}`);
  }
  for (const file of ['local-server.cjs', 'mongo-runtime.cjs', 'system-environment.cjs']) {
    await cp(path.join(project, 'desktop', file), path.join(stage, file));
  }
  await mkdir(path.join(stage, 'backend', 'scripts'), { recursive: true });
  await mkdir(path.join(stage, 'frontend'), { recursive: true });
  await cp(path.join(build, 'backend', 'scripts', 'database-backup.mjs'), path.join(stage, 'backend', 'scripts', 'database-backup.mjs'));
  await cp(path.join(build, 'frontend', 'package.json'), path.join(stage, 'frontend', 'package.json'));
  await cp(path.join(build, 'frontend', 'next.config.mjs'), path.join(stage, 'frontend', 'next.config.mjs'));
  await copyDirectory(path.join(build, 'backend', 'dist'), path.join(stage, 'backend', 'dist'));
  await copyDirectory(path.join(build, 'frontend', '.next'), path.join(stage, 'frontend', '.next'), ['cache', 'types', 'trace', 'diagnostics']);
  await copyDirectory(path.join(build, 'frontend', 'public'), path.join(stage, 'frontend', 'public'), ['gioi-thieu', 'juee-site']);
  await copyDependencies();
  const archive = path.join(assets, 'juee-runtime.zip');
  await rm(archive, { force: true });
  const zipped = spawnSync('zip', ['-qr', archive, '.'], { cwd: stage, stdio: 'inherit' });
  if (zipped.error || zipped.status !== 0) throw zipped.error ?? new Error('Chưa đóng gói được dữ liệu Android.');
  console.log('Đã đóng gói giao diện và máy chủ Android.');
} finally {
  await rm(stage, { recursive: true, force: true });
}
