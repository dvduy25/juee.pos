import { BadRequestException, Body, Controller, GoneException, HttpCode, Logger, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { hash } from 'argon2';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Types } from 'mongoose';
import { authenticator } from 'otplib';
import { z } from 'zod';
import { transaction } from '../config/db';
import { verifyAdminOrigin } from '../middleware/auth';
import { AccountToken, AdminAuditLog, PlatformGrant, User, UserSession, adminResetOtpKind } from '../models';
import { adminResetOtpDigest, notifyAdminPasswordChanged, requestAdminPasswordCode, requireAccountMail, tokenDigest } from '../services/account-email';
import { accountEmail as email, read } from '../validators/common';
import { adminReadPermissions, authCookies, authenticatorCode, consumeAdminOtp, cookieOptions, namedCookie } from './auth';

const recoveryCookie = 'juee_admin_password_recovery';
const recoveryCookieOptions = { ...cookieOptions('admin'), path: '/api/v1/admin-auth/reset-password' };
const activeAdmin = { permissions: { $all: adminReadPermissions } };
type RecoveryStep = 'AUTHENTICATOR' | 'PASSWORD';

const invalidCode = () => new BadRequestException('Mã OTP email không đúng hoặc đã hết hạn. Bạn có thể yêu cầu mã mới.');
const expiredRecovery = () => new GoneException('Bước xác minh trước đã hết hiệu lực. Hãy bắt đầu lại với mã OTP email mới.');

function recoveryFilter(req: Request, step: RecoveryStep) {
  const token = namedCookie(req, recoveryCookie);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw expiredRecovery();
  return { kind: adminResetOtpKind, digest: tokenDigest(token), recoveryStep: step, expiresAt: { $gt: new Date() } } as const;
}

function grantProof(grant: { _id: Types.ObjectId; totpSecret: string }) {
  return tokenDigest(`${grant._id}:${grant.totpSecret}`);
}

@Controller('admin-auth')
export class AdminPasswordRecoveryController {
  private readonly logger = new Logger('AdminPasswordRecovery');

  @Post('forgot-password')
  @HttpCode(202)
  forgotPassword(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    requireAccountMail();
    const input = read(z.object({ email }).strict(), body);
    res.clearCookie(recoveryCookie, recoveryCookieOptions);
    void this.sendPasswordCode(input.email).catch(() => this.logger.warn('Không xử lý được yêu cầu khôi phục mật khẩu Super Admin'));
    return { ok: true };
  }

  private async sendPasswordCode(address: string) {
    const user = await User.findOne({ email: address, locked: { $ne: true } }).select('email');
    if (user?.email && await PlatformGrant.exists({ userId: user._id, ...activeAdmin })) {
      await requestAdminPasswordCode({ id: user.id, email: user.email });
    }
  }

  @Post('reset-password/verify-email')
  @HttpCode(200)
  async verifyEmail(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    const input = read(z.object({ email, code: z.string().regex(/^\d{6}$/, 'Mã OTP email phải có 6 chữ số.') }).strict(), body);
    const user = await User.findOne({ email: input.email, locked: { $ne: true } }).select('_id').lean();
    if (!user) throw invalidCode();
    const token = await AccountToken.findOneAndUpdate({ kind: adminResetOtpKind, userId: user._id, recipientEmail: input.email,
      recoveryStep: null, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } }, { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
    if (!token || !/^[a-f0-9]{64}$/.test(token.digest) ||
      !timingSafeEqual(Buffer.from(token.digest, 'hex'), Buffer.from(adminResetOtpDigest(input.email, input.code), 'hex'))) throw invalidCode();

    const proof = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    const advanced = await AccountToken.updateOne({ _id: token._id, digest: token.digest, recoveryStep: null, expiresAt: { $gt: new Date() } },
      { $set: { digest: tokenDigest(proof), recoveryStep: 'AUTHENTICATOR', expiresAt, attempts: 0 } });
    if (!advanced.matchedCount) throw invalidCode();
    res.cookie(recoveryCookie, proof, { ...recoveryCookieOptions, expires: expiresAt });
    return { ok: true };
  }

  @Post('reset-password/verify-authenticator')
  @HttpCode(200)
  async verifyAuthenticator(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    const { otp } = read(z.object({ otp: authenticatorCode }).strict(), body);
    const filter = recoveryFilter(req, 'AUTHENTICATOR');
    const token = await AccountToken.findOneAndUpdate({ ...filter, attempts: { $lt: 5 } },
      { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
    if (!token) throw expiredRecovery();
    const grant = await PlatformGrant.findOne({ userId: token.userId, ...activeAdmin }).select('totpSecret').lean();
    const otpTime = Date.now();
    if (!grant || !authenticator.clone({ epoch: otpTime }).check(otp, grant.totpSecret)) {
      throw new UnauthorizedException('Mã Authenticator không hợp lệ hoặc đã hết hạn.');
    }

    const proof = randomBytes(32).toString('hex');
    await transaction(async session => {
      const advanced = await AccountToken.updateOne({ ...filter, expiresAt: { $gt: new Date() } },
        { $set: { digest: tokenDigest(proof), recoveryStep: 'PASSWORD', recoveryGrantProof: grantProof(grant) } }, { session });
      if (!advanced.matchedCount) throw expiredRecovery();
      await consumeAdminOtp(grant, Math.floor(otpTime / 30_000), session);
    });
    res.cookie(recoveryCookie, proof, { ...recoveryCookieOptions, expires: token.expiresAt });
    return { ok: true };
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    const { password } = read(z.object({ password: z.string().min(16, 'Mật khẩu Super Admin cần có ít nhất 16 ký tự.').max(128) }).strict(), body);
    const filter = recoveryFilter(req, 'PASSWORD');
    const token = await AccountToken.findOne(filter).lean();
    if (!token?.recipientEmail) throw expiredRecovery();
    const recipientEmail = token.recipientEmail;
    const passwordHash = await hash(password);
    await transaction(async session => {
      const grant = await PlatformGrant.findOne({ userId: token.userId, ...activeAdmin }).select('totpSecret').session(session).lean();
      if (!grant || token.recoveryGrantProof !== grantProof(grant)) throw expiredRecovery();
      const consumed = await AccountToken.deleteOne({ ...filter, expiresAt: { $gt: new Date() } }, { session });
      if (!consumed.deletedCount) throw expiredRecovery();
      const changed = await User.updateOne({ _id: token.userId, email: recipientEmail, locked: { $ne: true } }, { $set: { passwordHash } }, { session });
      if (!changed.matchedCount) throw expiredRecovery();
      await UserSession.deleteMany({ userId: token.userId }, { session });
      await AccountToken.deleteMany({ userId: token.userId, kind: 'RESET_PASSWORD' }, { session });
      await AdminAuditLog.insertOne({ actorId: token.userId, targetId: token.userId, action: 'ADMIN_RESET_PASSWORD',
        reason: 'Khôi phục mật khẩu bằng OTP email và Authenticator' }, { session });
    });
    res.clearCookie(recoveryCookie, recoveryCookieOptions);
    res.clearCookie(authCookies.admin, cookieOptions('admin'));
    void notifyAdminPasswordChanged(recipientEmail);
    return { ok: true };
  }
}
