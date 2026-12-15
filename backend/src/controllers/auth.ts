import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, Logger,
  Param, Post, Query, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { hash, verify } from 'argon2';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { ClientSession, Types } from 'mongoose';
import { authenticator } from 'otplib';
import { z } from 'zod';
import { found, isDuplicate } from '../utils/db';
import { accountEmail as email, accountPassword as password, accountPhone, label, objectId, read } from '../validators/common';
import { transaction } from '../config/db';
import { AccountToken, AdminAuditLog, Branch, PlatformGrant, User, UserSession, adminResetOtpKind } from '../models';
import { canAdmin, canManageBranches } from '../middleware/policy';
import { authenticate, sessionIssuer, sessionSurfaceFilter, signingSecret, verifyAdminOrigin, verifyOrigin, type SessionSurface } from '../middleware/auth';
import { adminResetOtpDigest, notifyAdminPasswordChanged, requestAccountLink, requestAdminPasswordCode, requireAccountMail, tokenDigest, verificationDigest } from '../services/account-email';
import { checkRegistrationOtp, consumeRegistrationOtp, registrationOtpChannels, registrationOtpOptions, sendRegistrationOtp } from '../services/registration-otp';
import { requireBusinessAvailable, canSignIntoBusinessAccount, tenantMembership } from '../services/tenants';
import { beginGoogle, beginGoogleSignup, exchangeGoogleCode, googleConfig, googleFlowCookie, googleSignupCookie,
  readGoogleFlow, readGoogleSignup } from '../services/google-auth';
import { socialDestination } from '../services/social-auth';
import { beginZalo, beginZaloSignup, exchangeZaloCode, readZaloFlow, readZaloSignup, zaloConfig, zaloCookie } from '../services/zalo-auth';
import { desktopBindings, desktopCloudRequest, desktopCredentials, findDesktopCloudUser, openDesktopCloudAccount } from '../services/desktop-account';
import { localDesktop } from '../services/desktop-mode';
import { discardDesktopRecovery, offerDesktopRecovery } from '../services/desktop-recovery';

const accountToken = z.string().regex(/^[a-f0-9]{64}$/);
export const authenticatorCode = z.string().regex(/^\d{6}$/, 'Mã Authenticator phải có 6 chữ số.');
export const adminReadPermissions = ['platform.admin', 'platform.read'];
const signupConflict = 'Số điện thoại hoặc CCCD đã được đăng ký.';
const registrationIdentity = z.object({
  phone: accountPhone,
  citizenId: z.string().trim().regex(/^\d{12}$/, 'Số CCCD phải có đúng 12 chữ số.'),
  issuedOn: z.string().date('Ngày cấp CCCD không hợp lệ.').refine(value =>
    value <= new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10), 'Ngày cấp CCCD không được ở tương lai.'),
  otp: z.string().regex(/^\d{6}$/, 'Mã OTP phải có đúng 6 chữ số.').optional(),
});
export const authCookies = { customer: 'juee_refresh', admin: 'juee_admin_refresh' } as const;
export const sessionLifetimes = { customer: 14 * 86400 * 1000, admin: 8 * 3600 * 1000 };
export const cookieOptions = (surface: SessionSurface) => ({
  httpOnly: true, secure: surface === 'customer' && process.env.NODE_ENV === 'production' && process.env.JUEE_LOCAL_DESKTOP !== 'true',
  sameSite: 'strict' as const, path: surface === 'admin' ? '/api/v1/admin-auth' : '/api/v1/auth',
});

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function registrationDetails(identity: z.output<typeof registrationIdentity>) {
  const registrationIdDigest = createHmac('sha256', process.env.ACCOUNT_IDENTITY_SECRET || signingSecret())
    .update(`juee:registration-id:${identity.citizenId}`).digest('hex');
  return { registrationPhone: identity.phone, registrationIdDigest, citizenIdIssuedOn: identity.issuedOn };
}

function requirePassword(hash: string | null | undefined): string {
  if (!hash) throw new ForbiddenException('Hãy đặt mật khẩu trong mục Bảo mật tài khoản để thực hiện thao tác này.');
  return hash;
}

function cookieToken(req: Request, surface: SessionSurface) {
  return req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${authCookies[surface]}=([a-f0-9]{64})(?:;|$)`))?.[1];
}

export function namedCookie(req: Request, name: string) {
  const prefix = name + '=';
  return req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(prefix))?.slice(prefix.length);
}

function accessResponse(sessionId: string, modeVersion?: string | null, surface: SessionSurface = 'customer') {
  return { accessToken: jwt.sign(modeVersion ? { modeVersion } : {}, signingSecret(), {
    subject: sessionId, expiresIn: '10m', algorithm: 'HS256', issuer: sessionIssuer(surface),
  }) };
}

export function sessionResponse(res: Response, sessionId: string, refresh: string, expiresAt: Date, modeVersion?: string | null, surface: SessionSurface = 'customer') {
  res.cookie(authCookies[surface], refresh, { ...cookieOptions(surface), expires: expiresAt });
  return accessResponse(sessionId, modeVersion, surface);
}

export async function consumeAdminOtp(grant: { _id: Types.ObjectId; totpSecret: string }, step: number, session: ClientSession) {
  const used = await PlatformGrant.updateOne({ _id: grant._id, totpSecret: grant.totpSecret, permissions: { $all: adminReadPermissions },
    $or: [{ lastOtpStep: { $lt: step } }, { lastOtpStep: { $exists: false } }] }, { $set: { lastOtpStep: step } }, { session });
  if (!used.matchedCount) throw new UnauthorizedException('Mã xác thực đã được dùng hoặc đã thay đổi. Hãy đợi mã tiếp theo.');
}

async function loginSession(req: Request, res: Response, body: unknown, surface: SessionSurface) {
  const admin = surface === 'admin';
  if (admin) verifyAdminOrigin(req);
  else verifyOrigin(req);
  const credentials = z.object({ email, password }).strict();
  const phoneCredentials = z.object({ phone: accountPhone, password }).strict();
  const input = admin ? read(credentials.extend({ otp: authenticatorCode }), body) : read(z.union([phoneCredentials, credentials]), body);
  const cloud = !admin && localDesktop ? await openDesktopCloudAccount(read(desktopCredentials, body)) : undefined;
  let recoveryOffered = false;
  try {
    const user = cloud ? await findDesktopCloudUser(cloud.account, input.password) :
      await User.findOne('phone' in input ? { registrationPhone: input.phone } : { email: input.email });
    if (!user?.passwordHash || user.locked || (!cloud && !await verify(user.passwordHash, input.password))) {
      throw new UnauthorizedException('Thông tin đăng nhập không hợp lệ');
    }
    const grant = await PlatformGrant.findOne({ userId: user._id });
    if (!admin && grant) throw new ForbiddenException('Hãy đăng nhập từ địa chỉ quản trị.');
    const code = 'otp' in input && typeof input.otp === 'string' ? input.otp : undefined;
    const otpTime = Date.now();
    if (admin && (!grant || !canAdmin(true, grant.permissions, 'platform.read') || !code ||
      !authenticator.clone({ epoch: otpTime }).check(code, grant.totpSecret))) {
      throw new UnauthorizedException('Thông tin đăng nhập hoặc mã xác thực không hợp lệ.');
    }
    if (user.emailVerificationRequired && !user.emailVerifiedAt) throw new ForbiddenException('Hãy xác minh email trước khi đăng nhập.');
    const refresh = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + sessionLifetimes[surface]);
    const session = await transaction(async session => {
      if (admin && grant) {
        await consumeAdminOtp(grant, Math.floor(otpTime / 30_000), session);
      } else if (!await canSignIntoBusinessAccount(user._id, session)) {
        throw new ForbiddenException('Cửa hàng chỉ cấp quyền đăng nhập cho chủ doanh nghiệp và quản lý.');
      }
      const updated = await User.updateOne({ _id: user._id, locked: { $ne: true }, passwordHash: user.passwordHash },
        { $set: { lastLoginAt: new Date() } }, { session });
      if (!updated.matchedCount) throw new UnauthorizedException();
      return UserSession.insertOne({ userId: user._id, refreshHash: digest(refresh), expiresAt, mfa: admin, surface,
        desktopVerified: cloud ? true : undefined }, { session });
    });
    if (cloud) recoveryOffered = await offerDesktopRecovery(session.id, cloud).catch(() => false);
    return sessionResponse(res, session.id, refresh, expiresAt, undefined, surface);
  } finally {
    if (!recoveryOffered) cloud?.close();
  }
}

type SocialProfile = { subject: string; name: string } & ({ provider: 'google'; email: string } | { provider: 'zalo' });

async function socialCustomer(profile: SocialProfile,
  identity?: ReturnType<typeof registrationDetails>, proof?: Awaited<ReturnType<typeof checkRegistrationOtp>>) {
  const refresh = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + sessionLifetimes.customer);
  const subject = profile.provider === 'google' ? { googleSubject: profile.subject } : { zaloSubject: profile.subject };
  try {
    return await transaction(async session => {
      let user = await User.findOne(subject).select('+managedByTenantId').session(session);
      if (identity && user) throw new ConflictException(profile.provider === 'google' ?
        'Tài khoản Google này đã được đăng ký.' : 'Tài khoản Zalo này đã được đăng ký.');
      if (!user) {
        if (profile.provider === 'google' && await User.exists({ email: profile.email }).session(session)) {
          throw new ConflictException('Email này đã có tài khoản JUEE POS.');
        }
        if (!identity) return undefined;
        const registrationPhoneVerifiedAt = await consumeRegistrationOtp(proof, session);
        const emailDetails = profile.provider === 'google' ? {
          email: profile.email, emailVerificationRequired: true, emailVerifiedAt: new Date(),
        } : {};
        user = await User.insertOne({ name: profile.name, ...subject, ...identity, ...emailDetails, registrationPhoneVerifiedAt }, { session });
      }
      if (user.locked || ((profile.provider === 'google' || user.emailVerificationRequired) && !user.emailVerifiedAt) ||
          user.managedByTenantId || await PlatformGrant.exists({ userId: user.id }).session(session) ||
          !await canSignIntoBusinessAccount(user._id, session)) throw new ForbiddenException();
      const authenticatedAt = new Date();
      const active = await User.updateOne({ _id: user.id, locked: { $ne: true } }, { $set: { lastLoginAt: authenticatedAt } }, { session });
      if (!active.matchedCount) throw new ForbiddenException();
      const loggedIn = await UserSession.insertOne({ userId: user._id, refreshHash: digest(refresh), expiresAt,
        surface: 'customer', mfa: false, socialAuthenticatedAt: authenticatedAt }, { session });
      return { sessionId: loggedIn.id, refresh, expiresAt };
    });
  } catch (cause) {
    if (isDuplicate(cause)) throw new ConflictException(signupConflict);
    throw cause;
  }
}

async function refreshSession(req: Request, res: Response, surface: SessionSurface) {
  if (surface === 'admin') verifyAdminOrigin(req);
  else verifyOrigin(req);
  const token = cookieToken(req, surface);
  if (!token) throw new UnauthorizedException();
  const refreshHash = digest(token);
  const previous = await UserSession.findOne({ refreshHash, ...sessionSurfaceFilter(surface), expiresAt: { $gt: new Date() } });
  if (!previous || !await User.exists({ _id: previous.userId, locked: { $ne: true } })) throw new UnauthorizedException();
  const grant = await PlatformGrant.findOne({ userId: previous.userId }).select('permissions').lean();
  if (surface === 'admin' ? !canAdmin(previous.mfa, grant?.permissions ?? [], 'platform.read') : grant || !await canSignIntoBusinessAccount(previous.userId)) {
    throw new UnauthorizedException();
  }
  // Android can terminate after the API returns a rotated cookie and before WebView persists it.
  // Keep the cloud-verified session usable in the private local API until it expires or is revoked.
  if (surface === 'customer' && localDesktop && process.env.JUEE_LOCAL_API_SOCKET && previous.desktopVerified) {
    return sessionResponse(res, previous.id, token, previous.expiresAt, previous.modeVersion, surface);
  }
  const refresh = randomBytes(32).toString('hex');
  const updated = await UserSession.findOneAndUpdate({ _id: previous._id, refreshHash }, { $set: { refreshHash: digest(refresh) } }, { returnDocument: 'after' });
  if (!updated) throw new UnauthorizedException();
  return sessionResponse(res, updated.id, refresh, updated.expiresAt, updated.modeVersion, surface);
}

async function logoutSession(req: Request, res: Response, surface: SessionSurface) {
  if (surface === 'admin') verifyAdminOrigin(req);
  else verifyOrigin(req);
  const token = cookieToken(req, surface);
  if (req.get('authorization')) {
    try {
      const session = await authenticate(req, { surface });
      await UserSession.deleteOne({ _id: session.id });
      if (localDesktop) discardDesktopRecovery(session.id);
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
    }
  }
  if (token) await UserSession.deleteOne({ refreshHash: digest(token), ...sessionSurfaceFilter(surface) });
  res.clearCookie(authCookies[surface], cookieOptions(surface));
  return { ok: true };
}

@Controller('admin-auth')
export class AdminAuthController {
  private readonly logger = new Logger('AdminAuth');

  @Get('ready')
  ready() {
    return { service: 'juee-local-admin' };
  }

  @Post('login')
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return loginSession(req, res, body, 'admin');
  }

  @Post('forgot-password')
  @HttpCode(202)
  forgotPassword(@Req() req: Request, @Body() body: unknown) {
    verifyAdminOrigin(req);
    requireAccountMail();
    const input = read(z.object({ email }).strict(), body);
    void this.sendPasswordCode(input.email).catch(() => this.logger.warn('Không xử lý được yêu cầu khôi phục mật khẩu Super Admin'));
    return { ok: true };
  }

  private async sendPasswordCode(address: string) {
    const user = await User.findOne({ email: address, locked: { $ne: true } }).select('email');
    if (user?.email && await PlatformGrant.exists({ userId: user._id, permissions: { $all: adminReadPermissions } })) {
      await requestAdminPasswordCode({ id: user.id, email: user.email });
    }
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyAdminOrigin(req);
    const input = read(z.object({ email, code: z.string().regex(/^\d{6}$/, 'Mã OTP email phải có 6 chữ số.'), otp: authenticatorCode,
      password: z.string().min(16, 'Mật khẩu Super Admin cần có ít nhất 16 ký tự.').max(128),
    }).strict(), body);
    const invalidCode = () => new BadRequestException('Mã OTP email không đúng hoặc đã hết hạn. Bạn có thể yêu cầu mã mới.');
    const user = await User.findOne({ email: input.email, locked: { $ne: true } }).select('_id').lean();
    if (!user) throw invalidCode();
    const token = await AccountToken.findOneAndUpdate({ kind: adminResetOtpKind, userId: user._id, recipientEmail: input.email,
      expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } }, { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
    if (!token || !/^[a-f0-9]{64}$/.test(token.digest) ||
      !timingSafeEqual(Buffer.from(token.digest, 'hex'), Buffer.from(adminResetOtpDigest(input.email, input.code), 'hex'))) throw invalidCode();
    const grant = await PlatformGrant.findOne({ userId: token.userId }).select('permissions totpSecret').lean();
    const otpTime = Date.now();
    if (!grant || !canAdmin(true, grant.permissions, 'platform.read') || !authenticator.clone({ epoch: otpTime }).check(input.otp, grant.totpSecret)) {
      throw new UnauthorizedException('Mã Authenticator không hợp lệ hoặc đã hết hạn.');
    }

    const passwordHash = await hash(input.password);
    await transaction(async session => {
      const consumed = await AccountToken.deleteOne({ _id: token._id, digest: token.digest, expiresAt: { $gt: new Date() } }, { session });
      if (!consumed.deletedCount) throw invalidCode();
      await consumeAdminOtp(grant, Math.floor(otpTime / 30_000), session);
      const changed = await User.updateOne({ _id: token.userId, email: input.email, locked: { $ne: true } }, { $set: { passwordHash } }, { session });
      if (!changed.matchedCount) throw invalidCode();
      await UserSession.deleteMany({ userId: token.userId }, { session });
      await AccountToken.deleteMany({ userId: token.userId, kind: 'RESET_PASSWORD' }, { session });
      await AdminAuditLog.insertOne({ actorId: token.userId, targetId: token.userId, action: 'ADMIN_RESET_PASSWORD',
        reason: 'Khôi phục mật khẩu bằng OTP email và Authenticator' }, { session });
    });
    res.clearCookie(authCookies.admin, cookieOptions('admin'));
    void notifyAdminPasswordChanged(input.email);
    return { ok: true };
  }

  @Post('refresh')
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return refreshSession(req, res, 'admin');
  }

  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return logoutSession(req, res, 'admin');
  }

  @Get('me')
  async me(@Req() req: Request) {
    const { user, mfa } = await authenticate(req, { management: true, surface: 'admin' });
    return { id: user.id, name: user.name, email: user.email, platformAdmin: true,
      platformWrite: canAdmin(mfa, user.platformGrant?.permissions ?? [], 'platform.write') };
  }
}

@Controller('auth')
export class AuthController {
  @Get('providers')
  providers(@Query('origin') origin: unknown) {
    return { google: !!googleConfig(process.env, origin), zalo: !!zaloConfig(process.env, origin) };
  }

  @Get('google/start')
  startGoogle(@Query('from') from: unknown, @Query('next') next: unknown, @Query('origin') origin: unknown,
    @Query('transition') transition: unknown, @Res() res: Response) {
    const entry = from === 'register' ? 'register' : 'login';
    const config = googleConfig(process.env, origin);
    if (!config) return res.redirect(303, `/${entry}?google=unavailable`);
    const flow = beginGoogle(config, entry, typeof next === 'string' ? next : '', transition === 'access');
    const cookie = googleFlowCookie();
    const signup = googleSignupCookie();
    res.set('Referrer-Policy', 'no-referrer');
    res.clearCookie(signup.name, signup.options);
    res.cookie(cookie.name, flow.cookie, { ...cookie.options, maxAge: flow.maxAge });
    return res.redirect(303, flow.url);
  }

  @Get('google/callback')
  async finishGoogle(@Req() req: Request, @Query() query: unknown, @Res() res: Response) {
    const cookie = googleFlowCookie();
    const flow = readGoogleFlow(namedCookie(req, cookie.name));
    const entry = flow?.from ?? 'login';
    const config = googleConfig(process.env, flow?.origin);
    const failure = (status: string) => res.redirect(303, `/${entry}?google=${status}`);
    res.set('Referrer-Policy', 'no-referrer');
    if (!config) return failure('unavailable');
    const result = z.object({ state: z.string().max(256), code: z.string().min(1).max(2048).optional(), error: z.string().max(100).optional() }).safeParse(query);
    if (!flow || !result.success || result.data.state !== flow.state) return failure('expired');
    res.clearCookie(cookie.name, cookie.options);
    if (result.data.error) return failure(result.data.error === 'access_denied' ? 'cancelled' : 'failed');
    if (!result.data.code) return failure('failed');
    try {
      const profile = await exchangeGoogleCode(config, flow, result.data.code);
      if (!profile.emailAuthoritative) return failure('unsupported_email');
      const customer = await socialCustomer({ ...profile, provider: 'google' });
      if (!customer) {
        const signup = googleSignupCookie();
        const pending = beginGoogleSignup({ ...profile, next: flow.next, origin: config.origin });
        res.cookie(signup.name, pending.cookie, { ...signup.options, maxAge: pending.maxAge });
        return res.redirect(303, '/register/google');
      }
      sessionResponse(res, customer.sessionId, customer.refresh, customer.expiresAt);
      const next = socialDestination(flow.next, config.origin);
      return res.redirect(303, flow.accessTransition ? '/login?' + new URLSearchParams({ google: 'connected', next }) : next);
    } catch (cause) {
      if (cause instanceof ConflictException) return failure('existing');
      if (cause instanceof ForbiddenException) return failure('restricted');
      return failure('failed');
    }
  }

  @Post('google/register')
  @HttpCode(200)
  async registerGoogle(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    verifyOrigin(req);
    const cookie = googleSignupCookie();
    const pending = readGoogleSignup(namedCookie(req, cookie.name));
    const config = googleConfig(process.env, req.get('origin'));
    if (!pending || !config || (pending.origin && pending.origin !== config.origin)) {
      throw new UnauthorizedException('Phiên đăng ký Google đã hết hạn. Hãy chọn lại tài khoản Google.');
    }
    const input = read(registrationIdentity.strict(), body);
    const proof = await checkRegistrationOtp(input.phone, input.otp);
    const customer = await socialCustomer({ ...pending, provider: 'google' }, registrationDetails(input), proof);
    if (!customer) throw new UnauthorizedException();
    res.clearCookie(cookie.name, cookie.options);
    sessionResponse(res, customer.sessionId, customer.refresh, customer.expiresAt);
    return { destination: socialDestination(pending.next, config.origin) };
  }

  @Get('zalo/start')
  startZalo(@Query('from') from: unknown, @Query('next') next: unknown, @Query('origin') origin: unknown,
    @Query('transition') transition: unknown, @Res() res: Response) {
    const entry = from === 'register' ? 'register' : 'login';
    const config = zaloConfig(process.env, origin);
    if (!config) return res.redirect(303, `/${entry}?zalo=unavailable`);
    const flow = beginZalo(config, entry, typeof next === 'string' ? next : '', transition === 'access');
    const cookie = zaloCookie('flow');
    const signup = zaloCookie('signup');
    res.set('Referrer-Policy', 'no-referrer');
    res.clearCookie(signup.name, signup.options);
    res.cookie(cookie.name, flow.cookie, { ...cookie.options, maxAge: flow.maxAge });
    return res.redirect(303, flow.url);
  }

  @Get('zalo/callback')
  async finishZalo(@Req() req: Request, @Query() query: unknown, @Res() res: Response) {
    const cookie = zaloCookie('flow');
    const flow = readZaloFlow(namedCookie(req, cookie.name));
    const config = zaloConfig(process.env, flow?.origin);
    const failure = (status: string) => res.redirect(303, `/${flow?.from ?? 'login'}?zalo=${status}`);
    res.set('Referrer-Policy', 'no-referrer');
    if (!config) return failure('unavailable');
    const result = z.object({ state: z.string().max(256), code: z.string().min(1).max(2048).optional(),
      error: z.string().max(100).optional() }).safeParse(query);
    if (!flow || flow.appId !== config.appId || !result.success || result.data.state !== flow.state) return failure('expired');
    res.clearCookie(cookie.name, cookie.options);
    if (result.data.error) return failure(result.data.error === 'access_denied' ? 'cancelled' : 'failed');
    if (!result.data.code) return failure('failed');
    try {
      const profile = await exchangeZaloCode(config, flow, result.data.code);
      const customer = await socialCustomer({ ...profile, provider: 'zalo' });
      if (!customer) {
        const signup = zaloCookie('signup');
        const pending = beginZaloSignup({ ...profile, origin: config.origin, next: flow.next });
        res.cookie(signup.name, pending.cookie, { ...signup.options, maxAge: pending.maxAge });
        return res.redirect(303, '/register/zalo');
      }
      sessionResponse(res, customer.sessionId, customer.refresh, customer.expiresAt);
      const next = socialDestination(flow.next, config.origin);
      return res.redirect(303, flow.accessTransition ? '/login?' + new URLSearchParams({ zalo: 'connected', next }) : next);
    } catch (cause) {
      if (cause instanceof ForbiddenException) return failure('restricted');
      return failure('failed');
    }
  }

  @Post('zalo/register')
  @HttpCode(200)
  async registerZalo(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    verifyOrigin(req);
    const cookie = zaloCookie('signup');
    const pending = readZaloSignup(namedCookie(req, cookie.name));
    const config = zaloConfig(process.env, req.get('origin'));
    if (!pending || !config || pending.origin !== config.origin || !pending.subject.startsWith(config.appId + ':')) {
      throw new UnauthorizedException('Phiên đăng ký Zalo đã hết hạn. Hãy chọn lại tài khoản Zalo.');
    }
    const input = read(registrationIdentity.strict(), body);
    const proof = await checkRegistrationOtp(input.phone, input.otp);
    const customer = await socialCustomer({ ...pending, provider: 'zalo' }, registrationDetails(input), proof);
    if (!customer) throw new UnauthorizedException();
    res.clearCookie(cookie.name, cookie.options);
    sessionResponse(res, customer.sessionId, customer.refresh, customer.expiresAt);
    return { destination: socialDestination(pending.next, config.origin) };
  }

  @Get('registration-otp')
  async registrationOtp() {
    return localDesktop ? (await desktopCloudRequest('/auth/registration-otp')).json() : registrationOtpOptions();
  }

  @Post('registration-otp')
  @HttpCode(200)
  async requestRegistrationOtp(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    verifyOrigin(req);
    const { phone, channel } = read(z.object({ phone: accountPhone, channel: z.enum(registrationOtpChannels) }).strict(), body);
    if (localDesktop) return (await desktopCloudRequest('/auth/registration-otp', { method: 'POST', data: { phone, channel } })).json();
    if (await User.exists({ registrationPhone: phone })) throw new ConflictException(signupConflict);
    const result = await sendRegistrationOtp(phone, channel);
    if (result.retryAfter) {
      res.setHeader('Retry-After', result.retryAfter);
      throw new HttpException('Bạn vừa yêu cầu mã OTP. Vui lòng thử lại sau.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return { resendAfterSeconds: result.resendAfterSeconds };
  }

  @Post('register')
  async register(@Body() body: unknown, @Req() req: Request) {
    verifyOrigin(req);
    const input = read(registrationIdentity.extend({ password, name: label }).strict(), body);
    if (localDesktop) {
      if (await desktopBindings().findOne({ _id: 'owner' })) {
        throw new ConflictException('Bản cài đã liên kết với tài khoản cloud. Hãy dùng tài khoản đó để đăng nhập.');
      }
      return (await desktopCloudRequest('/auth/register', { method: 'POST', data: input })).json();
    }
    const identity = registrationDetails(input);
    if (await User.exists({ $or: [{ registrationPhone: identity.registrationPhone }, { registrationIdDigest: identity.registrationIdDigest }] })) {
      throw new ConflictException(signupConflict);
    }
    const proof = await checkRegistrationOtp(input.phone, input.otp);
    const passwordHash = await hash(input.password);
    const account = { name: input.name, ...identity, passwordHash };
    try {
      const user = proof ? await transaction(async session => {
        const registrationPhoneVerifiedAt = await consumeRegistrationOtp(proof, session);
        return User.insertOne({ ...account, registrationPhoneVerifiedAt }, { session });
      }) : await User.create(account);
      return { id: user.id };
    } catch (error) {
      if (isDuplicate(error)) throw new ConflictException(signupConflict);
      throw error;
    }
  }

  @Post('login')
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return loginSession(req, res, body, 'customer');
  }

  @Post('refresh')
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return refreshSession(req, res, 'customer');
  }

  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return logoutSession(req, res, 'customer');
  }

  @Get('me')
  async me(@Req() req: Request) {
    const { user, staffMode, selectedBranch } = await authenticate(req);
    if (!await canSignIntoBusinessAccount(user._id)) throw new UnauthorizedException();
    const hasPassword = !!await User.exists({ _id: user._id, passwordHash: { $type: 'string', $ne: '' } });
    return { id: user.id, name: user.name, email: user.email, phone: user.registrationPhone, hasPassword, staffMode, selectedBranch };
  }

  @Get('site-account')
  async siteAccount(@Req() req: Request) {
    const token = cookieToken(req, 'customer');
    if (!token) return { name: null };
    const session = await UserSession.findOne({ refreshHash: digest(token), ...sessionSurfaceFilter('customer'),
      expiresAt: { $gt: new Date() } }).select('userId').lean();
    if (!session) return { name: null };
    const [user, grant, allowed] = await Promise.all([
      User.findOne({ _id: session.userId, locked: { $ne: true } }).select('name').lean(),
      PlatformGrant.exists({ userId: session.userId }),
      canSignIntoBusinessAccount(session.userId),
    ]);
    return { name: !grant && allowed ? user?.name ?? null : null };
  }

  @Post('branch-access')
  @HttpCode(200)
  async branchAccess(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const { tenantId, branchId, password: entered } = read(z.object({ tenantId: objectId, branchId: objectId, password: password.optional() }).strict(), body);
    if (entered !== undefined) {
      const current = await authenticate(req, { management: true });
      const user = found(await User.findById(current.userId).select('passwordHash').lean());
      if (!(await verify(requirePassword(user.passwordHash), entered))) throw new ForbiddenException('Mật khẩu tài khoản đang đăng nhập chưa đúng.');
    }
    return transaction(async session => {
      const current = await authenticate(req, { management: true, session });
      const { membership } = await tenantMembership(current.userId, tenantId, session);
      if (!canManageBranches(membership.role, membership.branchIds.map(String), branchId) ||
          !await Branch.exists({ _id: branchId, tenantId }).session(session)) {
        throw new ForbiddenException('Hãy đăng nhập bằng tài khoản chủ doanh nghiệp hoặc quản lý được giao chi nhánh này.');
      }
      if (entered === undefined) {
        if (current.selectedBranch) throw new ConflictException('Phiên này đã có chi nhánh. Tải lại trang để tiếp tục.');
        const age = Date.now() - (current.createdAt?.getTime() ?? 0);
        if (age < 0 || age > 10 * 60 * 1000) {
          throw new ForbiddenException({ code: 'BRANCH_PASSWORD_REQUIRED', message: 'Nhập mật khẩu để xác nhận chi nhánh đầu tiên.' });
        }
      }
      const selectedBranch = { tenantId, branchId };
      await UserSession.updateOne({ _id: current.id }, { $set: { selectedBranch } }, { session });
      return selectedBranch;
    });
  }

  @Post('work-mode')
  @HttpCode(200)
  async workMode(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const input = read(z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('STAFF'), tenantId: objectId, branchId: objectId }).strict(),
      z.object({ mode: z.literal('MANAGEMENT'), password }).strict(),
    ]), body);
    return transaction(async session => {
      const current = await authenticate(req, { session });
      const user = found(await User.findById(current.userId).session(session).select('passwordHash').lean());
      const confirmedHash = requirePassword(user.passwordHash);
      if (input.mode === 'STAFF') {
        if (current.staffMode) throw new ForbiddenException('Đang sử dụng chế độ Nhân viên.');
        const { membership } = await tenantMembership(current.userId, input.tenantId, session);
        if (!canManageBranches(membership.role, membership.branchIds.map(String), input.branchId)) throw new ForbiddenException();
        found(await Branch.exists({ _id: input.branchId, tenantId: input.tenantId }).session(session));
        await requireBusinessAvailable(input.tenantId, session);
      } else {
        if (!current.staffMode) throw new ConflictException('Đang sử dụng chế độ Quản lý.');
        if (!(await verify(confirmedHash, input.password))) throw new ForbiddenException('Mật khẩu tài khoản chưa đúng.');
      }
      const modeVersion = randomUUID();
      const update = input.mode === 'STAFF'
        ? { $set: { modeVersion, staffMode: { tenantId: input.tenantId, branchId: input.branchId } } }
        : { $set: { modeVersion }, $unset: { staffMode: 1 } };
      await UserSession.updateOne({ _id: current.id }, update, { session });
      return accessResponse(current.id, modeVersion);
    });
  }

  @Post('resend-verification')
  @HttpCode(200)
  async resendVerification(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    requireAccountMail();
    const input = read(z.object({ email }).strict(), body);
    const user = await User.findOne({ email: input.email });
    if (user?.email && !user.locked && !user.emailVerifiedAt) await requestAccountLink({ id: user.id, email: user.email }, 'VERIFY_EMAIL');
    return { ok: true };
  }

  @Post('verify-email')
  @HttpCode(200)
  async verifyEmail(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const input = read(z.union([
      z.object({ token: accountToken }).strict(),
      z.object({ email, code: z.string().regex(/^\d{6}$/) }).strict(),
    ]), body);
    const requestedDigest = 'token' in input ? tokenDigest(input.token) : verificationDigest(input.email, input.code);
    const now = new Date();
    if ('email' in input) {
      const user = await User.findOne({ email: input.email, locked: { $ne: true }, emailVerifiedAt: null }).select('_id').lean();
      if (!user) throw invalidAccountLink();
      const attempt = await AccountToken.findOneAndUpdate({ userId: user._id, kind: 'VERIFY_EMAIL', expiresAt: { $gt: now },
        $or: [{ attempts: { $exists: false } }, { attempts: { $lt: 5 } }] }, { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
      if (!attempt || attempt.digest !== requestedDigest) throw invalidAccountLink();
    }
    await transaction(async session => {
      const token = await AccountToken.findOne({ digest: requestedDigest }).session(session);
      if (!token || token.kind !== 'VERIFY_EMAIL' || token.expiresAt <= now) throw invalidAccountLink();
      const consumed = await AccountToken.deleteOne({ _id: token._id, digest: token.digest, expiresAt: { $gt: now } }, { session });
      if (!consumed.deletedCount) throw invalidAccountLink();
      const changed = await User.updateOne({ _id: token.userId, locked: { $ne: true } }, { $set: { emailVerifiedAt: now } }, { session });
      if (!changed.matchedCount) throw invalidAccountLink();
    });
    return { ok: true };
  }

  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    requireAccountMail();
    const input = read(z.object({ email }).strict(), body);
    const user = await User.findOne({ email: input.email });
    if (user?.email && !user.locked && !await PlatformGrant.exists({ userId: user._id })) {
      await requestAccountLink({ id: user.id, email: user.email }, 'RESET_PASSWORD');
    }
    return { ok: true };
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const input = read(z.object({ token: accountToken, password }).strict(), body);
    const token = await AccountToken.findOne({ digest: tokenDigest(input.token) });
    if (!token || token.kind !== 'RESET_PASSWORD' || token.expiresAt <= new Date()) throw invalidAccountLink();
    const passwordHash = await hash(input.password);
    await transaction(async session => {
      if (await PlatformGrant.exists({ userId: token.userId }).session(session)) throw invalidAccountLink();
      const consumed = await AccountToken.deleteOne({ _id: token._id, digest: token.digest, expiresAt: { $gt: new Date() } }, { session });
      if (!consumed.deletedCount) throw invalidAccountLink();
      const changed = await User.updateOne({ _id: token.userId, locked: { $ne: true } }, { $set: { passwordHash } }, { session });
      if (!changed.matchedCount) throw invalidAccountLink();
      await UserSession.deleteMany({ userId: token.userId }, { session });
    });
    return { ok: true };
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    if (localDesktop) throw new ForbiddenException('Đổi mật khẩu tài khoản JUEE POS trên website.');
    verifyOrigin(req);
    const session = await authenticate(req, { management: true });
    const input = read(z.object({ accountId: objectId.optional(), currentPassword: password, password }).strict(), body);
    if (input.accountId && input.accountId !== session.userId) throw new ForbiddenException('Chỉ đổi mật khẩu của tài khoản đang đăng nhập.');
    const user = await User.findById(session.userId).then(value => found(value));
    if (!(await verify(requirePassword(user.passwordHash), input.currentPassword))) throw new BadRequestException('Mật khẩu hiện tại không đúng.');
    const passwordHash = await hash(input.password);
    await transaction(async session => {
      await authenticate(req, { management: true, session });
      const changed = await User.updateOne({ _id: user._id, locked: { $ne: true }, passwordHash: user.passwordHash }, { $set: { passwordHash } }, { session });
      if (!changed.matchedCount) throw new ConflictException('Mật khẩu đã thay đổi. Hãy đăng nhập lại.');
      await UserSession.deleteMany({ userId: user._id }, { session });
      await AccountToken.deleteMany({ userId: user._id, kind: 'RESET_PASSWORD' }, { session });
    });
    res.clearCookie(authCookies.customer, cookieOptions('customer'));
    return { ok: true };
  }

  @Post('set-initial-password')
  @HttpCode(200)
  async setInitialPassword(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    verifyOrigin(req);
    const input = read(z.object({ password }).strict(), body);
    const current = await authenticate(req, { management: true });
    const now = Date.now();
    const authenticatedAt = current.socialAuthenticatedAt ?? current.googleAuthenticatedAt;
    if (!authenticatedAt || +authenticatedAt > now || now - +authenticatedAt > 5 * 60 * 1000) {
      throw new ForbiddenException('Hãy đăng nhập lại bằng Google hoặc Zalo rồi đặt mật khẩu trong vòng 5 phút.');
    }
    const passwordHash = await hash(input.password);
    await transaction(async session => {
      await authenticate(req, { management: true, session });
      const updated = await User.updateOne({ _id: current.userId, locked: { $ne: true },
        $or: [{ googleSubject: { $type: 'string' } }, { zaloSubject: { $type: 'string' } }],
        passwordHash: { $in: [null, ''] } }, { $set: { passwordHash } }, { session });
      if (!updated.matchedCount) throw new ConflictException('Tài khoản đã có mật khẩu. Hãy dùng chức năng đổi mật khẩu.');
      await AccountToken.deleteMany({ userId: current.userId, kind: 'RESET_PASSWORD' }, { session });
      await UserSession.deleteMany({ userId: current.userId }, { session });
    });
    res.clearCookie(authCookies.customer, cookieOptions('customer'));
    return { ok: true };
  }

  @Get('sessions')
  async sessions(@Req() req: Request) {
    const current = await authenticate(req, { management: true });
    const sessions = await UserSession.find({ userId: current.userId, expiresAt: { $gt: new Date() } }).select('createdAt expiresAt').sort({ expiresAt: -1 }).lean();
    return sessions.map(session => ({ ...session, current: session._id.toString() === current.id }));
  }

  @Delete('sessions/:id')
  async revokeSession(@Req() req: Request, @Param('id') rawId: string, @Res({ passthrough: true }) res: Response) {
    verifyOrigin(req);
    const current = await authenticate(req, { management: true });
    const id = read(objectId, rawId);
    await UserSession.deleteOne({ _id: id, userId: current.userId });
    if (id === current.id) res.clearCookie(authCookies.customer, cookieOptions('customer'));
    return { ok: true };
  }
}

function invalidAccountLink() {
  return new BadRequestException('Liên kết không hợp lệ hoặc đã hết hạn.');
}
