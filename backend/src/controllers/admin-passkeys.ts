import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { authenticator } from 'otplib';
import { z } from 'zod';
import { transaction } from '../config/db';
import { authenticate, verifyAdminOrigin } from '../middleware/auth';
import { AdminAuditLog, PlatformGrant, User, UserSession } from '../models';
import { read } from '../validators/common';
import { adminReadPermissions, authCookies, authenticatorCode, consumeAdminOtp, cookieOptions, namedCookie, sessionLifetimes, sessionResponse } from './auth';

const rpID = 'localhost';
const passkeyLimit = 8;
const challengeLifetime = 4 * 60_000;
const activeAdmin = { permissions: { $all: adminReadPermissions } };
const adminSession = { management: true, surface: 'admin' } as const;
const challengeCookies = { login: 'juee_passkey_login', register: 'juee_passkey_register' } as const;
const challengeCookieOptions = { httpOnly: true, sameSite: 'strict', path: '/api/v1/admin-auth/passkeys' } as const;
type ChallengeKind = keyof typeof challengeCookies;
const challenges = new Map<string, { origin: string; sessionId?: string; expiresAt: number }>();

const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/).max(64_000);
const passkeyId = encoded.max(1400);
const webAuthnResponse = z.object({ id: passkeyId, rawId: passkeyId, type: z.literal('public-key'), clientExtensionResults: z.object({}) });
const registrationResponse = webAuthnResponse.extend({ response: z.object({ clientDataJSON: encoded, attestationObject: encoded }) });
const authenticationResponse = webAuthnResponse.extend({ response: z.object({ clientDataJSON: encoded, authenticatorData: encoded,
  signature: encoded, userHandle: z.string().regex(/^[A-Za-z0-9_-]{16}$/) }) });

function passkeyOrigin(req: Request) {
  verifyAdminOrigin(req);
  const origin = req.get('origin')!;
  if (new URL(origin).hostname !== rpID) throw new ForbiddenException('Hãy mở Super Admin bằng địa chỉ localhost để dùng passkey.');
  return origin;
}

function saveChallenge(req: Request, res: Response, kind: ChallengeKind, challenge: string, origin: string, sessionId?: string) {
  const now = Date.now();
  for (const [key, value] of challenges) if (value.expiresAt <= now) challenges.delete(key);
  const previous = namedCookie(req, challengeCookies[kind]);
  if (previous) challenges.delete(previous);
  challenges.set(challenge, { origin, sessionId, expiresAt: now + challengeLifetime });
  res.cookie(challengeCookies[kind], challenge, { ...challengeCookieOptions, maxAge: challengeLifetime });
}

function takeChallenge(req: Request, res: Response, kind: ChallengeKind, origin: string, sessionId?: string) {
  const key = namedCookie(req, challengeCookies[kind]);
  const challenge = key && challenges.get(key);
  if (!key || !challenge || challenge.origin !== origin || challenge.expiresAt <= Date.now() || challenge.sessionId !== sessionId) {
    throw new BadRequestException('Yêu cầu xác minh thiết bị đã hết hạn. Hãy thử lại.');
  }
  challenges.delete(key);
  res.clearCookie(challengeCookies[kind], challengeCookieOptions);
  return key;
}

@Controller('admin-auth/passkeys')
export class AdminPasskeysController {
  @Get()
  async list(@Req() req: Request) {
    const actor = await authenticate(req, adminSession);
    const grant = await PlatformGrant.findOne({ userId: actor.userId, ...activeAdmin }).select('+passkeys').lean();
    return (grant?.passkeys ?? []).map(({ id, createdAt, lastUsedAt }) => ({ id, createdAt, lastUsedAt }));
  }

  @Post('register/options')
  async registerOptions(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origin = passkeyOrigin(req);
    const actor = await authenticate(req, adminSession);
    const grant = await PlatformGrant.findOne({ userId: actor.userId, ...activeAdmin }).select('+passkeys').lean();
    if (!grant || !actor.user.email) throw new ForbiddenException();
    if ((grant.passkeys?.length ?? 0) >= passkeyLimit) throw new ConflictException('Hãy thu hồi một passkey trước khi đăng ký thiết bị mới.');
    const options = await generateRegistrationOptions({ rpName: 'JUEE POS Super Admin', rpID,
      userID: new Uint8Array(Buffer.from(actor.userId, 'hex')), userName: actor.user.email, userDisplayName: actor.user.name,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, attestationType: 'none', timeout: 120_000,
      excludeCredentials: (grant.passkeys ?? []).map(({ id }) => ({ id })),
    });
    saveChallenge(req, res, 'register', options.challenge, origin, actor.id);
    return options;
  }

  @Post('register')
  async register(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origin = passkeyOrigin(req);
    const actor = await authenticate(req, adminSession);
    const { response, otp } = read(z.object({ response: registrationResponse, otp: authenticatorCode }).strict(), body);
    const grant = await PlatformGrant.findOne({ userId: actor.userId, ...activeAdmin }).lean();
    const time = Date.now();
    const step = Math.floor(time / 30_000);
    if (!grant || !authenticator.clone({ epoch: time }).check(otp, grant.totpSecret)) throw new BadRequestException('Mã Authenticator không hợp lệ hoặc đã hết hạn.');
    if ((grant.lastOtpStep ?? 0) >= step) throw new BadRequestException('Mã Authenticator đã được dùng. Hãy đợi mã tiếp theo.');
    const challenge = takeChallenge(req, res, 'register', origin, actor.id);
    const proof = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID,
      requireUserVerification: true }).catch(() => null);
    if (!proof?.verified) throw new BadRequestException('Chưa xác minh được thiết bị. Hãy bắt đầu đăng ký lại.');
    const credential = proof.registrationInfo.credential;
    await transaction(async session => {
      await authenticate(req, { ...adminSession, session });
      await consumeAdminOtp(grant, step, session);
      const added = await PlatformGrant.updateOne({ _id: grant._id, [`passkeys.${passkeyLimit - 1}`]: { $exists: false }, 'passkeys.id': { $ne: credential.id } },
        { $push: { passkeys: { id: credential.id, publicKey: Buffer.from(credential.publicKey).toString('base64url'),
          counter: credential.counter, createdAt: new Date() } } }, { session, runValidators: true });
      if (!added.modifiedCount) throw new ConflictException('Không thể thêm passkey này. Hãy kiểm tra danh sách thiết bị.');
      await AdminAuditLog.insertOne({ actorId: actor.userId, targetId: actor.userId, action: 'ADMIN_PASSKEY_ADDED', reason: 'Đăng ký passkey' }, { session });
    });
    return { ok: true };
  }

  @Post('login/options')
  async loginOptions(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origin = passkeyOrigin(req);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120_000 });
    saveChallenge(req, res, 'login', options.challenge, origin);
    return options;
  }

  @Post('login')
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origin = passkeyOrigin(req);
    const response = read(authenticationResponse, body);
    const challenge = takeChallenge(req, res, 'login', origin);
    const userId = Buffer.from(response.response.userHandle, 'base64url').toString('hex');
    const grant = await PlatformGrant.findOne({ userId, ...activeAdmin, 'passkeys.id': response.id }).select('+passkeys').lean();
    const key = grant?.passkeys?.find(item => item.id === response.id);
    const invalidPasskey = () => new UnauthorizedException('Chưa xác minh được passkey. Hãy kiểm tra thiết bị rồi thử lại.');
    if (!grant || !key) throw invalidPasskey();
    const proof = await verifyAuthenticationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID,
      requireUserVerification: true, credential: { id: key.id, publicKey: Buffer.from(key.publicKey, 'base64url'), counter: key.counter },
    }).catch(() => null);
    if (!proof?.verified) throw invalidPasskey();
    const now = new Date();
    const refresh = randomBytes(32).toString('hex');
    const expiresAt = new Date(+now + sessionLifetimes.admin);
    const login = await transaction(async session => {
      const updated = await PlatformGrant.updateOne({ _id: grant._id, ...activeAdmin, passkeys: { $elemMatch: { id: key.id, counter: key.counter } } },
        { $set: { 'passkeys.$[usedKey].counter': proof.authenticationInfo.newCounter, 'passkeys.$[usedKey].lastUsedAt': now } },
        { session, arrayFilters: [{ 'usedKey.id': key.id, 'usedKey.counter': key.counter }] });
      if (!updated.matchedCount) throw invalidPasskey();
      const user = await User.updateOne({ _id: grant.userId, locked: { $ne: true },
        $or: [{ emailVerificationRequired: { $ne: true } }, { emailVerifiedAt: { $type: 'date' } }] }, { $set: { lastLoginAt: now } }, { session });
      if (!user.matchedCount) throw invalidPasskey();
      return UserSession.insertOne({ userId: grant.userId, refreshHash: createHash('sha256').update(refresh).digest('hex'),
        expiresAt, surface: 'admin', mfa: true, adminPasskeyId: key.id }, { session });
    });
    return sessionResponse(res, login.id, refresh, expiresAt, undefined, 'admin');
  }

  @Delete(':id')
  async revoke(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    const credentialId = read(passkeyId, id);
    const signedOut = await transaction(async session => {
      const actor = await authenticate(req, { ...adminSession, session });
      const removed = await PlatformGrant.updateOne({ userId: actor.userId, ...activeAdmin, 'passkeys.id': credentialId },
        { $pull: { passkeys: { id: credentialId } } }, { session });
      if (!removed.modifiedCount) return false;
      await UserSession.deleteMany({ userId: actor.userId, surface: 'admin', adminPasskeyId: credentialId }, { session });
      await AdminAuditLog.insertOne({ actorId: actor.userId, targetId: actor.userId, action: 'ADMIN_PASSKEY_REVOKED', reason: 'Thu hồi passkey' }, { session });
      return actor.adminPasskeyId === credentialId;
    });
    if (signedOut) res.clearCookie(authCookies.admin, cookieOptions('admin'));
    return { signedOut };
  }
}
