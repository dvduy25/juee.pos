import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { AccountToken, type AccountTokenKind } from '../models';
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import nodemailer from 'nodemailer';
import { adminWebOrigin } from '../middleware/auth';
import { isDuplicate } from '../utils/db';

const logger = new Logger('AccountEmail');

export function accountMailConfigured(env = process.env) {
  return Boolean(env.SMTP_URL?.trim() && env.MAIL_FROM?.trim());
}

export function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function verificationDigest(email: string, code: string) {
  return createHmac('sha256', process.env.JWT_SECRET!).update(`verify-email:${email}:${code}`).digest('hex');
}

export function requireAccountMail() {
  if (!accountMailConfigured()) throw new ServiceUnavailableException('Dịch vụ email chưa được cấu hình.');
}

export async function requestAccountLink(user: { id: string; email: string }, kind: AccountTokenKind) {
  requireAccountMail();
  const verify = kind === 'VERIFY_EMAIL';
  const admin = kind === 'RESET_ADMIN_PASSWORD';
  const origin = admin ? adminWebOrigin() : process.env.WEB_ORIGIN;
  const url = new URL(verify ? '/verify-email' : '/reset-password', origin);
  const token = verify ? String(randomInt(100000, 1000000)) : randomBytes(32).toString('hex');
  const digest = verify ? verificationDigest(user.email, token) : tokenDigest(token);
  const issuedAt = new Date();
  const expiresAt = new Date(+issuedAt + (verify ? 10 : 30) * 60000);
  const limitResends = verify || admin;
  const cooldown = limitResends ? { $or: [{ issuedAt: null }, { issuedAt: { $lte: new Date(+issuedAt - 60000) } }] } : {};
  try {
    await AccountToken.updateOne({ userId: user.id, kind, ...cooldown }, { $set: {
      digest, expiresAt, issuedAt, attempts: 0, ...(admin && { recipientEmail: user.email }),
    } }, { upsert: true, runValidators: true });
  } catch (error) {
    if (limitResends && isDuplicate(error)) return false;
    throw error;
  }

  url.hash = new URLSearchParams(verify ? { email: user.email } : { token }).toString();
  const mail = verify ? {
    subject: 'Xác minh email JUEE POS',
    text: `Mã xác minh JUEE POS của bạn là ${token}. Mã có hiệu lực trong 10 phút.\n\n${url}`,
  } : admin ? {
    subject: 'Đặt lại mật khẩu Super Admin JUEE POS',
    text: `Mở liên kết sau trên máy đang chạy Super Admin trong vòng 30 phút. Bạn cần mã Authenticator để đặt mật khẩu mới.\n\n${url}`,
  } : {
    subject: 'Đặt lại mật khẩu JUEE POS',
    text: `Dùng liên kết sau trong vòng 30 phút để đặt lại mật khẩu.\n\n${url}`,
  };
  try {
    await sendAccountMail(user.email, mail, admin);
    return true;
  } catch {
    await AccountToken.deleteOne({ digest });
    logger.warn(`Không gửi được email loại ${kind}`);
    return false;
  }
}

export async function notifyAdminPasswordChanged(email: string) {
  try {
    requireAccountMail();
    await sendAccountMail(email, {
      subject: 'Mật khẩu Super Admin JUEE POS đã thay đổi',
      text: 'Mật khẩu Super Admin của bạn vừa được đặt lại và các phiên đăng nhập cũ đã kết thúc. Nếu bạn không thực hiện thao tác này, hãy kiểm tra ngay tài khoản quản trị.',
    }, true);
  } catch {
    logger.warn('Không gửi được thông báo đổi mật khẩu Super Admin');
  }
}

async function sendAccountMail(to: string, message: { subject: string; text: string }, admin: boolean) {
  const smtp = new URL(process.env.SMTP_URL!);
  const secure = smtp.protocol === 'smtps:';
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(smtp.hostname);
  const transport = nodemailer.createTransport({
    host: smtp.hostname, port: smtp.port ? Number(smtp.port) : secure ? 465 : 587, secure,
    requireTLS: !secure && (process.env.NODE_ENV === 'production' || admin && !local),
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
  });
  try {
    const result = await transport.sendMail({ from: process.env.MAIL_FROM, to, ...message });
    if (!result.accepted.length) throw new Error('No recipient accepted');
  } finally {
    transport.close();
  }
}
