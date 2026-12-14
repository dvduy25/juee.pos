import { BadGatewayException, BadRequestException, ConflictException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { z } from 'zod';
import { objectId } from '../validators/common';
import { desktopBindings, desktopCloudRequest } from './desktop-account';
import { cloudBackupLimit, noCloudBackup, type DesktopBackupManifest } from './desktop-mode';
import { desktopDataSettings, emptyDesktopWorkspace } from './desktop-recovery';

const execute = promisify(execFile);
const archiveScript = resolve(__dirname, '../../scripts/database-backup.mjs');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const manifest = z.object({ savedAt: z.string().datetime(), size: z.number().int().positive().max(cloudBackupLimit), sha256: sha });
let running = false;
export const backupBusy = () => running;
export const desktopDatabase = () => mongoose.connection.db!.databaseName;

export async function runBackupTask<T>(work: () => Promise<T>) {
  if (running) throw new ConflictException('Một tác vụ sao lưu đang chạy. Hãy đợi hoàn tất.');
  running = true;
  try {
    return await work();
  } finally {
    running = false;
  }
}

export async function cloudManifest(token: string) {
  const response = await desktopCloudRequest('/desktop-cloud/manifest', { token, timeout: 12_000 });
  const result = z.object({ backup: manifest.nullable() }).safeParse(await response.json().catch(() => null));
  if (!result.success) throw new BadGatewayException('Thông tin bản sao trên cloud không hợp lệ.');
  return result.data.backup;
}

export async function cloudWorkspace(token: string) {
  const response = await desktopCloudRequest('/desktop-cloud/workspace', { token, timeout: 12_000 });
  const result = z.object({ stores: z.number().int().nonnegative(), branches: z.number().int().nonnegative() })
    .safeParse(await response.json().catch(() => null));
  if (!result.success) throw new BadGatewayException('Chưa đọc được thông tin cửa hàng trên web.');
  return result.data;
}

async function withArchiveFiles<T>(token: string, work: (directory: string, key: string) => Promise<T>) {
  const response = await desktopCloudRequest('/desktop-cloud/key', { token, timeout: 12_000 });
  const result = z.object({ key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }).safeParse(await response.json().catch(() => null));
  if (!result.success) throw new BadGatewayException('Không lấy được khóa mã hóa bản sao lưu.');
  const directory = await mkdtemp(join(tmpdir(), 'juee-desktop-backup-'));
  try {
    return await work(directory, result.data.key);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function runArchive(args: string[], key: string, directory: string, database: string) {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new ServiceUnavailableException('Chưa kết nối được dữ liệu trên máy.');
  await execute(process.execPath, [archiveScript, ...args], {
    windowsHide: true, timeout: 600_000, env: { ...process.env, BACKUP_DESKTOP_DATA: 'true', BACKUP_DIR: directory,
      BACKUP_MONGODB_URI: uri, BACKUP_MONGODB_DB: database, BACKUP_ENCRYPTION_KEY: key,
      BACKUP_RESTORE_URI: uri, BACKUP_RESTORE_DB: database },
  }).catch(() => { throw new BadRequestException('Không xử lý được bản sao dữ liệu. Kiểm tra dung lượng trống và thử lại.'); });
}

export async function uploadBackup(token: string, base: DesktopBackupManifest | null) {
  if (await emptyDesktopWorkspace()) throw new ConflictException('Máy này chưa có dữ liệu cửa hàng để sao lưu.');
  const database = desktopDatabase();
  return withArchiveFiles(token, async (directory, key) => {
    await runArchive(['backup'], key, directory, database);
    const name = (await readdir(directory)).find(item => item.endsWith('.juee-backup'));
    if (!name) throw new BadRequestException('Chưa tạo được bản sao dữ liệu.');
    const path = join(directory, name);
    if ((await stat(path)).size > cloudBackupLimit) {
      throw new PayloadTooLargeException('Bản sao vượt 64 MB. Bạn vẫn có thể sao lưu thủ công thư mục dữ liệu.');
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const sha256 = hash.digest('hex');
    await desktopDataSettings().updateOne({ _id: 'workspace' }, {
      $set: { backupAttempt: { database, sha256 } },
    }, { upsert: true });
    const archive = await openAsBlob(path, { type: 'application/octet-stream' });
    const response = await desktopCloudRequest('/desktop-cloud/snapshot', {
      token, method: 'POST', archive, backupBase: base?.sha256 ?? noCloudBackup, timeout: 600_000,
    });
    const metadata = manifest.safeParse(await response.json().catch(() => null));
    if (!metadata.success || metadata.data.sha256 !== sha256 || metadata.data.size !== archive.size) {
      throw new BadGatewayException('Máy chủ chưa xác nhận đã lưu bản sao.');
    }
    await desktopDataSettings().updateOne({ _id: 'workspace' }, {
      $set: { lastBackup: { ...metadata.data, database } }, $unset: { 'automatic.lastError': '', backupAttempt: '' },
    }, { upsert: true });
    return metadata.data;
  });
}

export async function stageRestore(token: string, cloudId: string, expected: DesktopBackupManifest | 'web', emptyOnly = false) {
  const control = desktopDataSettings();
  if ((await control.findOne({ _id: 'workspace' }))?.pending) {
    throw new ConflictException('Đã chuẩn bị một bản khôi phục. Hãy mở lại ứng dụng.');
  }
  return withArchiveFiles(token, async (directory, key) => {
    const fromWeb = expected === 'web';
    const response = await desktopCloudRequest(fromWeb ? '/desktop-cloud/workspace/archive' : '/desktop-cloud/backup',
      { token, timeout: 600_000 });
    const info = manifest.safeParse({
      size: Number(response.headers.get('content-length')),
      sha256: response.headers.get('X-Juee-Backup-SHA256'),
      savedAt: fromWeb ? response.headers.get('X-Juee-Backup-Saved-At') : expected.savedAt,
    });
    if (!response.body || !info.success) {
      await response.body?.cancel().catch(() => {});
      throw new BadGatewayException('Thông tin dữ liệu tải về không hợp lệ.');
    }
    const { size, sha256 } = info.data;
    if (!fromWeb && (expected.size !== size || expected.sha256 !== sha256)) {
      await response.body.cancel().catch(() => {});
      throw new ConflictException('Bản sao trên cloud vừa được cập nhật. Hãy kiểm tra lại trước khi tải.');
    }
    const file = join(directory, 'restore.juee-backup');
    const digest = createHash('sha256');
    let received = 0;
    await pipeline(response.body as ReadableStream, new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > size) callback(new Error('Archive length exceeded'));
        else {
          digest.update(chunk);
          callback(null, chunk);
        }
      },
    }), createWriteStream(file, { flags: 'wx', mode: 0o600 })).catch(() => {
      throw new BadGatewayException('Bản sao tải về bị thiếu hoặc sai. Hãy tải lại.');
    });
    if (received !== size || digest.digest('hex') !== sha256) {
      throw new BadGatewayException('Bản sao tải về bị thiếu hoặc sai. Hãy tải lại.');
    }
    const database = 'juee_desktop_r_' + randomBytes(12).toString('hex');
    const staged = mongoose.connection.getClient().db(database);
    let pending = false;
    try {
      await runArchive(['restore', file], key, directory, database);
      const restored = await desktopBindings(staged).findOne({ _id: 'owner', cloudId });
      if (!restored || !objectId.safeParse(restored.localId).success ||
          !await staged.collection('User').findOne({ _id: new mongoose.Types.ObjectId(restored.localId), locked: { $ne: true } })) {
        throw new BadRequestException('Bản sao không thuộc tài khoản cloud này.');
      }
      if (emptyOnly && !await emptyDesktopWorkspace()) {
        throw new ConflictException('Máy đã có dữ liệu. Hãy dùng mục Sao lưu đám mây để khôi phục.');
      }
      await control.updateOne({ _id: 'workspace' }, {
        $set: { pending: { database, from: desktopDatabase(), ...(fromWeb ? {} : { backup: expected }) } },
      }, { upsert: true });
      pending = true;
      return { restartRequired: true };
    } finally {
      if (!pending) await staged.dropDatabase().catch(() => {});
    }
  });
}
