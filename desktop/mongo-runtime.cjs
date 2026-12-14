'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { chmod, mkdir, mkdtemp, readdir, rename, rm, stat } = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const mongoVersion = '8.2.6';
const targets = {
  'darwin-arm64': {
    archive: `osx/mongodb-macos-arm64-${mongoVersion}.tgz`,
    checksum: 'ef8301d05cdb4686775aee1ddce391b5f1cd67cdc61179c2d21dab246a2c4f1b',
    binary: 'mongod',
    tar: '/usr/bin/tar',
  },
  'win32-x64': {
    archive: `windows/mongodb-windows-x86_64-${mongoVersion}.zip`,
    checksum: 'a4a5909d24fc0b1a8c615071fb01fa4308ac7d8ed89322c75c8ddb7342891c53',
    binary: 'mongod.exe',
    tar: 'tar.exe',
  },
};

async function installMongoRuntime(dataDirectory, status) {
  const target = targets[`${process.platform}-${process.arch}`];
  if (!target) throw new Error('Phiên bản này hỗ trợ macOS Apple Silicon và Windows x64.');
  const runtime = path.join(dataDirectory, 'runtime', mongoVersion);
  const binary = path.join(runtime, target.binary);
  if ((await stat(binary).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  }))?.isFile()) return binary;

  status('Đang tải cơ sở dữ liệu để dùng offline. Lần đầu cần kết nối mạng.');
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(path.join(runtime, 'install-'));
  const archive = path.join(temporary, path.basename(target.archive));
  try {
    const response = await fetch(`https://fastdl.mongodb.org/${target.archive}`, {
      redirect: 'error', signal: AbortSignal.timeout(240_000),
    });
    if (!response.ok || !response.body) throw new Error('Máy chủ tải MongoDB chưa phản hồi.');
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== target.checksum) throw new Error('Tệp tải về không khớp mã kiểm tra.');

    await execute(target.tar, ['-xf', archive, '-C', temporary], { windowsHide: true, timeout: 120_000 });
    const extracted = (await readdir(temporary, { withFileTypes: true })).filter(item => item.isDirectory());
    if (extracted.length !== 1) throw new Error('Gói MongoDB không có cấu trúc dự kiến.');
    const executable = path.join(temporary, extracted[0].name, 'bin', target.binary);
    if (process.platform !== 'win32') await chmod(executable, 0o700);
    await rename(executable, binary);
    return binary;
  } catch (cause) {
    throw new Error('Chưa cài được cơ sở dữ liệu. Kiểm tra kết nối mạng rồi mở lại JUEE POS.', { cause });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

module.exports = { installMongoRuntime };
