import {
  BadRequestException, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable, NotFoundException, Post, Req, Res,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, createHmac } from 'node:crypto';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { authenticate, signingSecret, verifyOrigin } from '../middleware/auth';
import { cloudArchiveSignature, cloudBackupLimit, localDesktop } from '../services/desktop-mode';
import { canSignIntoBusinessAccount } from '../services/tenants';

type CloudRequest = Request & { backupOwner: string };
type SavedBackup = { _id: string; archive: Buffer; size: number; sha256: string; savedAt: Date };

function backups() {
  return mongoose.connection.db!.collection<SavedBackup>('DesktopCloudBackup', { promoteBuffers: true });
}

@Injectable()
class CloudBackupGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    if (localDesktop) throw new NotFoundException();
    const req = context.switchToHttp().getRequest<CloudRequest>();
    if (req.method !== 'GET') verifyOrigin(req);
    const current = await authenticate(req, { management: true });
    if (!await canSignIntoBusinessAccount(current.user._id)) throw new ForbiddenException();
    req.backupOwner = current.userId;
    return true;
  }
}

@Controller('desktop-cloud')
@UseGuards(CloudBackupGuard)
export class DesktopCloudController {
  @Get('key')
  async key(@Req() req: CloudRequest) {
    const secret = process.env.DESKTOP_BACKUP_SECRET || signingSecret();
    return { key: createHmac('sha256', secret).update('juee:desktop-cloud:v1:' + req.backupOwner).digest('base64') };
  }

  @Post('backup')
  @UseInterceptors(FileInterceptor('archive', { limits: { fileSize: cloudBackupLimit, files: 1, fields: 0 } }))
  async save(@Req() req: CloudRequest, @UploadedFile() file?: { buffer: Buffer }) {
    const archive = file?.buffer;
    if (!archive || archive.length <= Buffer.byteLength(cloudArchiveSignature) + 28 ||
        !archive.subarray(0, Buffer.byteLength(cloudArchiveSignature)).equals(Buffer.from(cloudArchiveSignature))) {
      throw new BadRequestException('Tệp sao lưu không hợp lệ.');
    }
    const manifest = { size: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), savedAt: new Date() };
    await backups().updateOne({ _id: req.backupOwner }, { $set: { ...manifest, archive } }, { upsert: true });
    return manifest;
  }

  @Get('backup')
  async download(@Req() req: CloudRequest, @Res() res: Response) {
    const backup = await backups().findOne({ _id: req.backupOwner });
    if (!backup) throw new NotFoundException('Tài khoản này chưa có bản sao lưu cloud.');
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(backup.size),
      'X-Juee-Backup-SHA256': backup.sha256,
    });
    res.end(backup.archive);
  }
}
