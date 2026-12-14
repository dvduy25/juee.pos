import {
  BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, Head,
  HttpCode, Injectable, NotFoundException, PayloadTooLargeException, Post, Req, Res, UnauthorizedException,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { authenticate, verifyOrigin } from '../middleware/auth';
import { PlatformGrant, User } from '../models';
import { cloudArchiveSignature, cloudBackupLimit, legacyCloudBackupLimit, localDesktop, noCloudBackup } from '../services/desktop-mode';
import { canSignIntoBusinessAccount } from '../services/tenants';
import { desktopCloudKey, streamWebData, webDataSummary } from '../services/desktop-web-data';
import { isDuplicate } from '../utils/db';
import { z } from 'zod';
import { transaction } from '../config/db';
import { read } from '../validators/common';
import { appendRetailSale, authorizeRetailScope, receiveRetailSale, retailSale, retailSalesAfter, syncPosition, syncScope } from '../services/desktop-retail-sync';
import { createRetailSyncGrant, requireRetailSyncGrant, retailSyncToken, revokeRetailSyncGrant } from '../services/desktop-sync-access';
import { androidRetailBranches, androidRetailCatalog } from '../services/android-retail-catalog';
import { receiveRestaurantSale, restaurantSale, type RestaurantSale } from '../services/desktop-restaurant-sync';
import { appendSale, saleEntriesAfter, saleScopeId } from '../services/desktop-sales-journal';

type CloudRequest = Request & { backupOwner: string; backupGrant?: string; retailGrant?: Awaited<ReturnType<typeof requireRetailSyncGrant>> };
type BackupManifest = { size: number; sha256: string; savedAt: Date };
type SavedBackup = BackupManifest & { _id: string; archive?: Buffer; fileId?: mongoose.mongo.ObjectId };
type BackupGrant = { _id: string; digest: string; passwordVersion: string };
const signature = Buffer.from(cloudArchiveSignature);
const tokenPattern = /^Bearer (juee_backup_([a-f0-9]{24})_[a-f0-9]{64})$/;
const backupPaths = new Set(['GET key', 'GET manifest', 'POST snapshot', 'POST automatic/revoke']);
const syncPaths = new Set(['POST sync/push', 'POST sync/pull', 'POST sync/revoke', 'POST sync/branches', 'POST sync/catalog',
  'POST sync/restaurant/push', 'POST sync/restaurant/pull']);
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function backups() {
  return mongoose.connection.db!.collection<SavedBackup>('DesktopCloudBackup', { promoteBuffers: true });
}

function archives() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'DesktopCloudArchive' });
}

function grants() {
  return mongoose.connection.db!.collection<BackupGrant>('DesktopCloudGrant');
}

function manifestFields(backup: BackupManifest) {
  return { size: backup.size, sha256: backup.sha256, savedAt: backup.savedAt };
}

@Injectable()
class CloudBackupGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    if (localDesktop) throw new NotFoundException();
    const req = context.switchToHttp().getRequest<CloudRequest>();
    if (req.method !== 'GET') verifyOrigin(req);
    const route = req.path.replace(/^\/api\/v1\/desktop-cloud\//, '').replace(/\/$/, '');
    const authorization = req.get('authorization');
    const retailToken = authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (retailToken && retailSyncToken.test(retailToken)) {
      if (!syncPaths.has(req.method + ' ' + route)) throw new UnauthorizedException();
      req.retailGrant = await requireRetailSyncGrant(retailToken, route === 'sync/revoke');
      req.backupOwner = req.retailGrant.ownerId;
      return true;
    }
    const token = authorization?.match(tokenPattern);
    if (token) {
      if (!backupPaths.has(req.method + ' ' + route)) throw new UnauthorizedException();
      const grant = await grants().findOne({ _id: token[2]!, digest: sha256(token[1]!) });
      if (!grant) throw new UnauthorizedException();
      if (route === 'automatic/revoke') {
        req.backupOwner = grant._id;
        req.backupGrant = grant.digest;
        return true;
      }
      const user = await User.findOne({ _id: grant._id, locked: { $ne: true } }).select('passwordHash').lean();
      if (!user?.passwordHash || sha256(user.passwordHash) !== grant.passwordVersion ||
          await PlatformGrant.exists({ userId: user._id }) || !await canSignIntoBusinessAccount(user._id)) {
        throw new UnauthorizedException();
      }
      req.backupOwner = grant._id;
      req.backupGrant = grant.digest;
      return true;
    }
    const current = await authenticate(req, { management: true });
    if (!await canSignIntoBusinessAccount(current.user._id)) throw new ForbiddenException();
    req.backupOwner = current.userId;
    return true;
  }
}

async function replaceBackup(owner: string, manifest: BackupManifest,
  content: { archive: Buffer } | { fileId: mongoose.mongo.ObjectId }, base?: string) {
  const filter = { _id: owner, ...(base === noCloudBackup ? { sha256: { $exists: false } } :
    base ? { sha256: base } : {}) };
  const previous = await backups().findOneAndUpdate(filter, {
    $set: { ...manifest, ...content },
    $unset: 'fileId' in content ? { archive: '' } : { fileId: '' },
  }, { projection: { fileId: 1 }, upsert: !base || base === noCloudBackup }).catch(error => {
    if (!isDuplicate(error)) throw error;
    throw new ConflictException('Bản sao trên cloud vừa thay đổi. Hãy kiểm tra lại.');
  });
  if (!previous && base && base !== noCloudBackup) throw new ConflictException('Bản sao trên cloud vừa thay đổi. Hãy kiểm tra lại.');
  if (previous?.fileId) await archives().delete(previous.fileId).catch(() => {});
}

@Controller('desktop-cloud')
@UseGuards(CloudBackupGuard)
export class DesktopCloudController {
  @Post('sync/branches')
  @HttpCode(200)
  async retailBranches(@Req() req: CloudRequest) {
    if (!req.retailGrant) throw new UnauthorizedException();
    return { branches: await androidRetailBranches(req.backupOwner) };
  }

  @Post('sync/catalog')
  @HttpCode(200)
  async retailCatalog(@Req() req: CloudRequest, @Body() body: unknown) {
    if (!req.retailGrant) throw new UnauthorizedException();
    return androidRetailCatalog(req.backupOwner, read(syncScope, body));
  }

  @Post('sync/grant')
  @HttpCode(200)
  grantRetailSync(@Req() req: CloudRequest, @Body('restaurants') restaurants: unknown) {
    return createRetailSyncGrant(req.backupOwner, restaurants === true);
  }

  @Post('sync/revoke')
  @HttpCode(200)
  async revokeSync(@Req() req: CloudRequest) {
    if (!req.retailGrant) throw new UnauthorizedException();
    await revokeRetailSyncGrant(req.retailGrant);
    return { ok: true };
  }

  @Post('sync/push')
  @HttpCode(200)
  syncRetailSale(@Req() req: CloudRequest, @Body() body: unknown) {
    if (!req.retailGrant) throw new UnauthorizedException();
    const input = read(z.object({ scope: syncScope, sale: retailSale }).strict(), body);
    return transaction(async session => {
      const scope = await authorizeRetailScope(req.backupOwner, input.scope, session);
      if (await receiveRetailSale(scope, req.backupOwner, input.sale, session)) {
        await appendRetailSale(input.scope, input.sale, session);
      }
      return { accepted: true };
    });
  }

  @Post('sync/pull')
  @HttpCode(200)
  async pullRetailSales(@Req() req: CloudRequest, @Body() body: unknown) {
    if (!req.retailGrant) throw new UnauthorizedException();
    const input = read(z.object({ scope: syncScope, after: syncPosition }).strict(), body);
    await authorizeRetailScope(req.backupOwner, input.scope);
    return { entries: await retailSalesAfter(input.scope, input.after) };
  }

  @Post('sync/restaurant/push')
  @HttpCode(200)
  syncRestaurantSale(@Req() req: CloudRequest, @Body() body: unknown) {
    if (!req.retailGrant) throw new UnauthorizedException();
    const input = read(z.object({ scope: syncScope, sale: restaurantSale }).strict(), body);
    return transaction(async session => {
      const scope = await authorizeRetailScope(req.backupOwner, input.scope, session, true, 'restaurant');
      if (await receiveRestaurantSale(scope, req.backupOwner, input.sale, session)) {
        await appendSale(saleScopeId(input.scope, 'restaurant'), input.sale, session);
      }
      return { accepted: true };
    });
  }

  @Post('sync/restaurant/pull')
  @HttpCode(200)
  async pullRestaurantSales(@Req() req: CloudRequest, @Body() body: unknown) {
    if (!req.retailGrant) throw new UnauthorizedException();
    const input = read(z.object({ scope: syncScope, after: syncPosition }).strict(), body);
    await authorizeRetailScope(req.backupOwner, input.scope, undefined, false, 'restaurant');
    return { entries: await saleEntriesAfter<RestaurantSale>(saleScopeId(input.scope, 'restaurant'), input.after) };
  }

  @Get('key')
  key(@Req() req: CloudRequest) {
    return { key: desktopCloudKey(req.backupOwner).toString('base64') };
  }

  @Get('workspace')
  workspace(@Req() req: CloudRequest) {
    return webDataSummary(req.backupOwner);
  }

  @Get('workspace/archive')
  async exportWorkspace(@Req() req: CloudRequest, @Res() res: Response) {
    await streamWebData(req.backupOwner, async (file, size, sha256) => {
      await authenticate(req, { management: true });
      this.setDownloadHeaders(res, { size, sha256, savedAt: new Date() });
      await pipeline(createReadStream(file), res);
    });
  }

  @Post('automatic/grant')
  @HttpCode(200)
  async grantAutomatic(@Req() req: CloudRequest) {
    const user = await User.findById(req.backupOwner).select('passwordHash').lean();
    if (!user?.passwordHash) throw new ForbiddenException();
    const token = 'juee_backup_' + req.backupOwner + '_' + randomBytes(32).toString('hex');
    await grants().updateOne({ _id: req.backupOwner }, {
      $set: { digest: sha256(token), passwordVersion: sha256(user.passwordHash) },
    }, { upsert: true });
    return { token };
  }

  @Post('automatic/revoke')
  @HttpCode(200)
  async revokeAutomatic(@Req() req: CloudRequest) {
    if (!req.backupGrant) throw new UnauthorizedException();
    await grants().deleteOne({ _id: req.backupOwner, digest: req.backupGrant });
    return { ok: true };
  }

  @Get('manifest')
  async manifest(@Req() req: CloudRequest) {
    const backup = await backups().findOne({ _id: req.backupOwner }, { projection: { archive: 0 } });
    return { backup: backup ? manifestFields(backup) : null };
  }

  @Post('backup')
  @UseInterceptors(FileInterceptor('archive', { limits: { fileSize: legacyCloudBackupLimit, files: 1, fields: 0 } }))
  async save(@Req() req: CloudRequest, @UploadedFile() file?: { buffer: Buffer }) {
    const archive = file?.buffer;
    if (!archive || archive.length <= signature.length + 28 || !archive.subarray(0, signature.length).equals(signature)) {
      throw new BadRequestException('Tệp sao lưu không hợp lệ.');
    }
    const manifest = { size: archive.length, sha256: sha256(archive), savedAt: new Date() };
    await replaceBackup(req.backupOwner, manifest, { archive });
    return manifest;
  }

  @Post('snapshot')
  @HttpCode(200)
  async snapshot(@Req() req: CloudRequest) {
    const length = Number(req.get('content-length'));
    const base = req.get('x-juee-backup-base');
    if (!Number.isSafeInteger(length) || length <= signature.length + 28 ||
        req.get('content-type') !== 'application/octet-stream' ||
        !base || (base !== noCloudBackup && !/^[a-f0-9]{64}$/.test(base))) {
      throw new BadRequestException('Thông tin bản sao không hợp lệ.');
    }
    if (length > cloudBackupLimit) throw new PayloadTooLargeException('Bản sao vượt 64 MB.');
    const current = await backups().findOne({ _id: req.backupOwner }, { projection: { sha256: 1 } });
    if ((current?.sha256 ?? noCloudBackup) !== base) throw new ConflictException('Bản sao trên cloud vừa thay đổi. Hãy kiểm tra lại.');
    const digest = createHash('sha256');
    let received = 0;
    const validate = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        const prefixSize = Math.max(0, Math.min(chunk.length, signature.length - received));
        if (received + chunk.length > length || (prefixSize &&
            !chunk.subarray(0, prefixSize).equals(signature.subarray(received, received + prefixSize)))) {
          callback(new BadRequestException('Tệp sao lưu không hợp lệ.'));
          return;
        }
        received += chunk.length;
        digest.update(chunk);
        callback(null, chunk);
      },
      flush(callback) {
        callback(received === length ? undefined : new BadRequestException('Tệp sao lưu chưa đầy đủ.'));
      },
    });
    const bucket = archives();
    const upload = bucket.openUploadStream('juee-desktop.juee-backup');
    try {
      await pipeline(req, validate, upload);
      if (req.backupGrant && !await grants().findOne({ _id: req.backupOwner, digest: req.backupGrant })) {
        throw new UnauthorizedException();
      }
      const manifest = { size: received, sha256: digest.digest('hex'), savedAt: new Date() };
      await replaceBackup(req.backupOwner, manifest, { fileId: upload.id }, base);
      return manifest;
    } catch (error) {
      await upload.abort().catch(() => {});
      await bucket.delete(upload.id).catch(() => {});
      throw error;
    }
  }

  @Head('backup')
  async describe(@Req() req: CloudRequest, @Res() res: Response) {
    const backup = await backups().findOne({ _id: req.backupOwner }, { projection: { archive: 0 } });
    if (!backup) throw new NotFoundException('Tài khoản này chưa có bản sao lưu cloud.');
    this.setDownloadHeaders(res, backup);
    res.end();
  }

  @Get('backup')
  async download(@Req() req: CloudRequest, @Res() res: Response) {
    const backup = await backups().findOne({ _id: req.backupOwner });
    if (!backup) throw new NotFoundException('Tài khoản này chưa có bản sao lưu cloud.');
    this.setDownloadHeaders(res, backup);
    if (backup.fileId) await pipeline(archives().openDownloadStream(backup.fileId), res);
    else res.end(backup.archive);
  }

  private setDownloadHeaders(res: Response, backup: BackupManifest) {
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(backup.size),
      'X-Juee-Backup-SHA256': backup.sha256,
      'X-Juee-Backup-Saved-At': backup.savedAt.toISOString(),
      'Cache-Control': 'no-store',
    });
  }
}
