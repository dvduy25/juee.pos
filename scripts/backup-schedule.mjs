// Separate from the web/API processes. Only the encrypted archive can leave this host.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';

const execute = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const backupScript = join(root, 'backend/scripts/database-backup.mjs');
const label = 'vn.juee.pos.database-backup';
const plist = join(homedir(), 'Library/LaunchAgents', label + '.plist');
const hours = 6;
const archivePattern = /^juee-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[0-9a-f]{16}\.juee-backup$/;
const path = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const now = () => new Date().toISOString();
const readConfig = async name => {
  try { return parseEnv(await readFile(join(root, name), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
};
const atomic = async (file, data) => {
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(temp, file);
};

async function configuration() {
  const settings = { ...await readConfig('.env.database-backup'), ...process.env };
  const dir = resolve(settings.BACKUP_SCHEDULE_DIR || join(homedir(), 'Library/Application Support/JUEE POS Backups'));
  const file = join(dir, 'status.json');
  const remote = [settings.BACKUP_S3_BUCKET, settings.BACKUP_S3_REGION, settings.BACKUP_S3_OWNER, settings.BACKUP_S3_PROFILE].some(Boolean);
  return { settings, dir, file, remote };
}

async function localCopy(settings, dir) {
  const backend = settings.BACKUP_MONGODB_URI ? {} : await readConfig('backend/.env');
  const uri = settings.BACKUP_MONGODB_URI || backend.MONGODB_URI || backend.DATABASE_URL;
  if (!uri || !settings.BACKUP_ENCRYPTION_KEY) throw new Error('config');
  await execute(process.execPath, [backupScript, 'backup'], {
    timeout: 1800000, env: { PATH: path, BACKUP_MONGODB_URI: uri, BACKUP_MONGODB_DB: settings.BACKUP_MONGODB_DB || '',
      BACKUP_ENCRYPTION_KEY: settings.BACKUP_ENCRYPTION_KEY, BACKUP_DIR: dir },
  });
}

export async function awsLock(file, settings, run = execute) {
  const { BACKUP_S3_BUCKET: bucket, BACKUP_S3_REGION: region, BACKUP_S3_OWNER: owner, BACKUP_S3_PROFILE: profile } = settings;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket || '') || !/^[a-z]{2}-[a-z]+-\d+$/.test(region || '') ||
      !/^\d{12}$/.test(owner || '') || !/^[\w.-]{1,64}$/.test(profile || '')) throw new Error('config');
  const key = 'juee/' + basename(file);
  const aws = async (operation, ...args) => {
    const { stdout } = await run('aws', ['s3api', operation, '--bucket', bucket, '--expected-bucket-owner', owner, '--key', key,
      '--region', region, '--profile', profile, '--output', 'json', '--no-cli-pager', ...args], {
      timeout: 900000, env: { HOME: homedir(), PATH: path, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true', AWS_EC2_METADATA_DISABLED: 'true' },
    });
    return JSON.parse(stdout);
  };
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const checksum = hash.digest('base64');
  const until = new Date(Date.now() + 30 * 86400000);
  until.setMilliseconds(0);
  const receipt = file + '.s3.json';
  const existing = existsSync(receipt) ? JSON.parse(await readFile(receipt, 'utf8')) : undefined;
  let version = existing?.bucket === bucket && existing.owner === owner && existing.key === key && existing.checksum === checksum ? existing.version : null;
  let deadline = existing?.until;
  if (!version) {
    const result = await aws('put-object', '--body', file, '--checksum-algorithm', 'SHA256', '--checksum-sha256', checksum,
      '--if-none-match', '*', '--object-lock-mode', 'COMPLIANCE', '--object-lock-retain-until-date', until.toISOString());
    if (!result.VersionId || result.VersionId === 'null' || result.ChecksumSHA256 !== checksum) throw new Error('verification');
    version = result.VersionId;
    deadline = until.toISOString();
    // Keep the returned version even when the subsequent retention check loses the connection.
    await atomic(receipt, { bucket, owner, key, checksum, version, until: deadline });
  }
  const { Retention } = await aws('get-object-retention', '--version-id', version);
  if (Retention?.Mode !== 'COMPLIANCE' || !(Date.parse(Retention.RetainUntilDate) >= Date.parse(deadline))) throw new Error('verification');
  await atomic(receipt, { bucket, owner, key, checksum, version, until: deadline, verified: true });
  return deadline;
}

async function schedule(force) {
  const { dir, file, settings, remote } = await configuration();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const permissions = await stat(dir);
  if (permissions.mode & 0o077) throw new Error('permissions');
  const list = async () => (await readdir(dir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && archivePattern.test(entry.name)).map(entry => entry.name).sort().reverse();
  const state = { checkedAt: now(), local: 'error', remote: remote ? 'pending' : 'unconfigured' };
  try {
    let archives = await list();
    const age = archives.length ? Date.now() - (await stat(join(dir, archives[0]))).mtimeMs : Infinity;
    if (force || age < 0 || age >= hours * 3600000) {
      await localCopy(settings, dir);
      archives = await list();
    }
    const latest = await stat(join(dir, archives[0]));
    state.local = 'ok';
    state.savedAt = latest.mtime.toISOString();
    state.bytes = latest.size;
    state.filename = archives[0];
    if (remote) {
      let waiting = 0;
      for (const name of archives) {
        const archive = join(dir, name);
        const receipt = archive + '.s3.json';
        const result = existsSync(receipt) ? JSON.parse(await readFile(receipt, 'utf8')) : undefined;
        if (result?.verified && result.key === 'juee/' + name &&
            result.owner === settings.BACKUP_S3_OWNER && result.bucket === settings.BACKUP_S3_BUCKET) {
          if (name === archives[0]) state.lockedUntil = result.until;
          continue;
        }
        if (++waiting > 4) { state.remaining = waiting - 4; continue; }
        try {
          // Recheck queued files, which may be much older than this upload attempt.
          await execute(process.execPath, [backupScript, 'verify', archive], {
            timeout: 1800000, env: { PATH: path, BACKUP_ENCRYPTION_KEY: settings.BACKUP_ENCRYPTION_KEY },
          });
          const until = await awsLock(archive, settings);
          if (name === archives[0]) state.lockedUntil = until;
        } catch { state.remote = 'error'; }
      }
      if (state.remote !== 'error' && !state.remaining && Date.parse(state.lockedUntil) > Date.now()) state.remote = 'locked';
    }
  } finally {
    await atomic(file, state);
  }
  if (state.remote === 'error') throw new Error('remote');
  console.log(JSON.stringify(state));
}

async function install(command) {
  if (process.platform !== 'darwin') throw new Error('macOS only');
  const domain = 'gui/' + process.getuid();
  const loaded = await execute('/bin/launchctl', ['print', domain + '/' + label]).then(() => true, () => false);
  if (command === 'disable') {
    if (loaded) await execute('/bin/launchctl', ['bootout', domain + '/' + label]);
    if (existsSync(plist)) await unlink(plist);
    console.log('Đã tắt lịch. Các bản sao vẫn được giữ lại.');
    return;
  }
  if (loaded) { console.log('Lịch sao lưu đang bật.'); return; }
  const { dir } = await configuration();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await stat(dir)).mode & 0o077) throw new Error('permissions');
  const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const node = ['/opt/homebrew/bin/node','/usr/local/bin/node'].find(p => existsSync(p)) || process.execPath;
  const program = [node, script, 'tick'].map(s => '<string>' + escape(s) + '</string>').join('');
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
    '<key>Label</key><string>' + label + '</string><key>ProgramArguments</key><array>' + program + '</array>' +
    '<key>RunAtLoad</key><true/><key>StartInterval</key><integer>900</integer>' +
    '<key>ProcessType</key><string>Background</string>' +
    '<key>StandardErrorPath</key><string>' + escape(join(dir,'error.log')) + '</string></dict></plist>\n';
  await mkdir(dirname(plist), { recursive: true });
  await writeFile(plist, xml, { mode: 0o600 });
  await chmod(plist, 0o600);
  await execute('/usr/bin/plutil', ['-lint', plist]);
  await execute('/bin/launchctl', ['bootstrap', domain, plist]);
  console.log('Đã bật lịch sao lưu mỗi 6 giờ, kiểm tra mỗi 15 phút khi đăng nhập Mac.');
}

async function main() {
  const command = process.argv[2] || 'status';
  if (['enable', 'disable'].includes(command)) await install(command);
  else if (command === 'tick' || command === 'now') await schedule(command === 'now');
  else if (command === 'status') {
    const { file, remote } = await configuration();
    const state = JSON.parse(await readFile(file, 'utf8'));
    const elapsed = Date.now() - Date.parse(state.savedAt);
    const fresh = elapsed >= 0 && elapsed < (hours + 1) * 3600000;
    if (remote && state.remote === 'unconfigured') state.remote = 'pending';
    console.log(JSON.stringify({ ...state, fresh }, null, 2));
    if (!fresh || state.local !== 'ok' || ['pending','error'].includes(state.remote)) process.exitCode = 1;
  } else throw new Error('usage');
}

if (script === process.argv[1]) main().catch(error => {
  console.error(({ remote: 'Đã lưu trên máy. Chưa xác nhận được khóa chống xóa ở kho riêng.',
    permissions: 'Thư mục sao lưu phải thuộc quyền riêng của người dùng (700).',
    config: 'Thiếu cấu hình MongoDB hoặc khóa mã hóa.', usage: 'Dùng enable, disable, now, tick hoặc status.' })[error.message]
    || 'Tác vụ sao lưu chưa hoàn tất. Kiểm tra cấu hình, kết nối và quyền trên máy.');
  process.exitCode = 1;
});
