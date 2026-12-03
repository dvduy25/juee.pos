import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const vnpayEnvironments = ['SANDBOX', 'PRODUCTION'] as const;
type Environment = typeof vnpayEnvironments[number];
export const vnpayReference = /^JV[A-F0-9]{36}$/;

export function apiOrigin() {
  const value = process.env.VNPAY_API_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  const url = value && URL.canParse(value) ? new URL(value) : undefined;
  if (!url || url.origin !== value || url.protocol !== 'https:' || url.origin.length > 220) {
    throw new ServiceUnavailableException('Máy chủ chưa cấu hình địa chỉ HTTPS cho VNPAY.');
  }
  return url.origin;
}

export function vnpayEndpoint(environment: Environment) {
  if (environment === 'SANDBOX' && process.env.NODE_ENV !== 'production') return 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
  if (environment === 'PRODUCTION') {
    const value = process.env.VNPAY_PAYMENT_URL;
    if (value && /^https:\/\/pay\.vnpay\.vn\/(?:paymentv2\/)?vpcpay\.html$/.test(value)) return value;
  }
  throw new ServiceUnavailableException('Máy chủ chưa cấu hình cổng VNPAY cho môi trường này.');
}

function encryptionKey() {
  const secret = process.env.VNPAY_KEY_ENCRYPTION_SECRET;
  if (!secret || secret.length < 32) throw new ServiceUnavailableException('Máy chủ chưa cấu hình mã hóa khóa VNPAY.');
  return createHash('sha256').update(secret).digest();
}

export function vnpaySetupIssue(environment: Environment) {
  try {
    apiOrigin();
    vnpayEndpoint(environment);
    encryptionKey();
    return null;
  } catch (error) {
    if (!(error instanceof ServiceUnavailableException)) throw error;
    return error.message;
  }
}

export function encryptVnpaySecret(context: string, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [nonce, cipher.getAuthTag(), ciphertext].map(value => value.toString('base64url')).join('.');
}

export function decryptVnpaySecret(context: string, value: string) {
  const [nonce, tag, ciphertext] = value.split('.').map(part => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), nonce);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function vnpayQuery(fields: Record<string, string>) {
  const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
  return Object.keys(fields).filter(key => key.startsWith('vnp_') && !['vnp_SecureHash', 'vnp_SecureHashType'].includes(key))
    .sort().map(key => `${encode(key)}=${encode(fields[key])}`).join('&');
}

export function vnpaySignature(fields: Record<string, string>, secret: string) {
  return createHmac('sha512', secret).update(vnpayQuery(fields)).digest('hex');
}

export function validVnpaySignature(fields: Record<string, string>, secret: string) {
  const signature = fields.vnp_SecureHash ?? '';
  return /^[a-f0-9]{128}$/i.test(signature) &&
    timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(vnpaySignature(fields, secret), 'hex'));
}

export const vnpayTime = (date: Date) => new Date(date.getTime() + 7 * 3600000).toISOString().slice(0, 19).replace(/\D/g, '');
