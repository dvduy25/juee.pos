import { ConflictException, HttpException, Logger, UnauthorizedException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { signingSecret } from '../middleware/auth';
import { desktopBindings, desktopCloudRequest } from './desktop-account';
import { backupBusy, cloudManifest, desktopDatabase, runBackupTask, uploadBackup } from './desktop-archives';
import type { DesktopBackupManifest, DesktopData } from './desktop-mode';
import { desktopDataSettings, emptyDesktopWorkspace } from './desktop-recovery';

const tokenSchema = z.string().regex(/^juee_backup_[a-f0-9]{24}_[a-f0-9]{64}$/);
const stoppedErrors = new Set(['conflict', 'permission', 'size']);
const key = () => createHmac('sha256', signingSecret()).update('juee:local:automatic-backup').digest();

function seal(token: string, cloudId: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), nonce);
  cipher.setAAD(Buffer.from(cloudId));
  return Buffer.concat([nonce, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

function unseal(secret: string, cloudId: string) {
  try {
    const bytes = Buffer.from(secret, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(cloudId));
    decipher.setAuthTag(bytes.subarray(-16));
    return tokenSchema.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  } catch {
    throw new UnauthorizedException();
  }
}

async function revoke(token: string) {
  await desktopCloudRequest('/desktop-cloud/automatic/revoke', { method: 'POST', token, timeout: 5000 }).catch(() => {});
}

function isKnownBackup(remote: DesktopBackupManifest, database: string, settings?: DesktopData | null) {
  return [settings?.lastBackup, settings?.backupAttempt].some(backup => backup?.database === database && backup.sha256 === remote.sha256);
}

export class DesktopAutoBackup {
  private timer?: NodeJS.Timeout;
  private watcher?: mongoose.mongo.ChangeStream;
  private readonly logger = new Logger(DesktopAutoBackup.name);
  private stopped = false;
  private revision = 1;
  private uploaded = 0;
  private ready = false;

  start() {
    void this.watch();
    const interval = process.env.NODE_ENV === 'test' ? 500 : 30_000;
    this.timer = setInterval(() => {
      if (!this.watcher) void this.watch();
      this.schedule();
    }, interval).unref();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.watcher?.close();
  }

  schedule() {
    if (!this.ready || this.stopped) return;
    void this.tick().catch(() => this.logger.warn('Chưa đọc được trạng thái sao lưu tự động.'));
  }

  private async watch() {
    if (this.watcher || this.stopped) return;
    const watcher = this.watcher = mongoose.connection.db!.watch([{
      $match: {
        'ns.coll': { $nin: ['Session', 'AccountToken', 'RegistrationPhoneOtp', 'guestsessions'] },
        operationType: { $in: ['insert', 'update', 'replace', 'delete'] },
      },
    }], { maxAwaitTimeMS: 1000 });
    try {
      this.ready = true;
      for await (const _change of watcher) this.revision++;
    } catch {
      if (!this.stopped) this.revision++;
    } finally {
      await watcher.close().catch(() => {});
      if (this.watcher === watcher) this.watcher = undefined;
    }
  }

  async enable(token: string, cloudId: string) {
    const database = desktopDatabase();
    const settings = await desktopDataSettings().findOne({ _id: 'workspace' });
    if (settings?.pending) throw new ConflictException('Hãy mở lại ứng dụng để dùng bản khôi phục đã tải.');
    const backup = await cloudManifest(token);
    if (backup && !isKnownBackup(backup, database, settings)) {
      throw new ConflictException('Cloud có bản sao khác. Hãy tải bản sao về hoặc chủ động sao lưu dữ liệu máy này trước khi bật tự động.');
    }
    const response = await desktopCloudRequest('/desktop-cloud/automatic/grant', { method: 'POST', token });
    const grant = z.object({ token: tokenSchema }).parse(await response.json()).token;
    try {
      await desktopDataSettings().updateOne({ _id: 'workspace' }, {
        $set: { automatic: { cloudId, database, secret: seal(grant, cloudId) } },
      }, { upsert: true });
    } catch (error) {
      await revoke(grant);
      throw error;
    }
    this.revision++;
  }

  async disable(cloudId: string) {
    const settings = await desktopDataSettings().findOneAndUpdate({ _id: 'workspace', 'automatic.cloudId': cloudId },
      { $unset: { automatic: '' } });
    if (settings?.automatic) {
      try {
        await revoke(unseal(settings.automatic.secret, cloudId));
      } catch { /* The local setting is already disabled. */ }
    }
  }

  private async tick() {
    if (this.revision === this.uploaded || backupBusy()) return;
    const settings = await desktopDataSettings().findOne({ _id: 'workspace' });
    const automatic = settings?.automatic;
    if (!automatic || settings.pending || automatic.database !== desktopDatabase() ||
        stoppedErrors.has(automatic.lastError ?? '') || backupBusy()) return;

    const started = this.revision;
    await runBackupTask(async () => {
      try {
        if (await emptyDesktopWorkspace()) return;
        if (!await desktopBindings().findOne({ _id: 'owner', cloudId: automatic.cloudId })) return;
        const token = unseal(automatic.secret, automatic.cloudId);
        const remote = await cloudManifest(token);
        if (remote && !isKnownBackup(remote, automatic.database, settings)) {
          throw new ConflictException();
        }
        if (remote && settings.backupAttempt?.sha256 === remote.sha256) {
          await desktopDataSettings().updateOne({ _id: 'workspace' }, {
            $set: { lastBackup: { ...remote, database: automatic.database } }, $unset: { backupAttempt: '' },
          });
        }
        await uploadBackup(token, remote);
        this.uploaded = started;
      } catch (error) {
        const status = error instanceof HttpException ? error.getStatus() : 0;
        const lastError = status === 409 ? 'conflict' : status === 401 || status === 403 ? 'permission' :
          status === 413 ? 'size' : status === 400 ? 'archive' : 'connection';
        if (lastError !== automatic.lastError) {
          await desktopDataSettings().updateOne({ _id: 'workspace', 'automatic.secret': automatic.secret },
            { $set: { 'automatic.lastError': lastError } });
        }
      }
    });
  }
}
