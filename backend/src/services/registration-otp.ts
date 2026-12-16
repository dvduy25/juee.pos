import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { signingSecret } from '../middleware/auth';
import { RegistrationPhoneOtp } from '../models';
import { isDuplicate } from '../utils/db';

export const registrationOtpChannels = ['ZALO', 'SMS'] as const;
type Channel = typeof registrationOtpChannels[number];
type PhoneProof = { key: string; challengeId: string };

const logger = new Logger('RegistrationOtp');
const esmsOrigin = 'https://rest.esms.vn/MainService.svc/json/';
const validitySeconds = 300;
const resendSeconds = 60;
const sendWindowMs = 60 * 60_000;
const maxSends = 5;
const maxAttempts = 5;
const unavailable = 'Kênh gửi mã OTP chưa sẵn sàng.';

function esmsConfig() {
  const apiKey = process.env.ESMS_API_KEY?.trim();
  const secret = process.env.ESMS_SECRET_KEY?.trim();
  const brand = process.env.ESMS_SMS_BRANDNAME?.trim();
  const smsTemplate = process.env.ESMS_SMS_OTP_TEMPLATE?.trim();
  const oaId = process.env.ESMS_ZALO_OA_ID?.trim();
  const zaloTemplateId = process.env.ESMS_ZALO_OTP_TEMPLATE_ID?.trim();
  const zaloOtpField = process.env.ESMS_ZALO_OTP_FIELD?.trim() || 'otp';
  return apiKey && secret ? {
    credentials: { ApiKey: apiKey, SecretKey: secret },
    SMS: brand && smsTemplate?.includes('{otp}') ? { brand, template: smsTemplate } : undefined,
    ZALO: oaId && zaloTemplateId ? { oaId, templateId: zaloTemplateId, otpField: zaloOtpField } : undefined,
  } : undefined;
}

function required() {
  return process.env.NODE_ENV === 'production' || process.env.REGISTRATION_OTP_REQUIRED === 'true';
}

export function registrationOtpOptions() {
  const config = esmsConfig();
  return { required: required(), channels: required() ? registrationOtpChannels.filter(channel => !!config?.[channel]) : [] };
}

function digest(value: string) {
  return createHmac('sha256', signingSecret()).update(`juee:registration-otp:${value}`).digest('hex');
}

async function dispatch(request: { endpoint: string; body: object }, channel: Channel) {
  try {
    const response = await fetch(esmsOrigin + request.endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request.body), signal: AbortSignal.timeout(8_000), redirect: 'error',
    });
    const result = await response.json();
    if (response.ok && String(result?.CodeResult) === '100') return;
    const code = String(result?.CodeResult ?? '');
    logger.warn(`eSMS ${channel} rejected request (HTTP ${response.status}${/^\d{1,4}$/.test(code) ? `, code ${code}` : ''})`);
  } catch {
    logger.warn(`eSMS ${channel} did not return an accepted response`);
  }
  throw new ServiceUnavailableException('Chưa gửi được mã OTP. Vui lòng thử lại hoặc chọn kênh khác.');
}

export async function sendRegistrationOtp(phone: string, channel: Channel) {
  const config = esmsConfig();
  const sms = channel === 'SMS' ? config?.SMS : undefined;
  const zalo = channel === 'ZALO' ? config?.ZALO : undefined;
  if (!required() || !config || (!sms && !zalo)) throw new ServiceUnavailableException(unavailable);
  if (!phone.startsWith('+84')) throw new BadRequestException('Gửi OTP qua Zalo hoặc SMS hỗ trợ số điện thoại Việt Nam.');

  const now = new Date();
  const key = digest(`phone:${phone}`);
  const challengeId = randomUUID();
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const windowActive = { $gt: ['$sendWindowEndsAt', now] };
  try {
    await RegistrationPhoneOtp.updateOne({ _id: key, resendAt: { $lte: now },
      $or: [{ sendWindowEndsAt: { $lte: now } }, { sends: { $lt: maxSends } }] }, [{ $set: {
      challengeId, codeDigest: digest(`${key}:${challengeId}:${code}`), attempts: 0,
      expiresAt: new Date(+now + validitySeconds * 1000), resendAt: new Date(+now + resendSeconds * 1000),
      sendWindowEndsAt: { $cond: [windowActive, '$sendWindowEndsAt', new Date(+now + sendWindowMs)] },
      sends: { $cond: [windowActive, { $add: ['$sends', 1] }, 1] }, purgeAt: new Date(+now + 2 * sendWindowMs),
    } }], { upsert: true, updatePipeline: true });
  } catch (cause) {
    if (!isDuplicate(cause)) throw cause;
    const previous = await RegistrationPhoneOtp.findById(key).select('sends resendAt sendWindowEndsAt').lean();
    const permittedAt = Math.max(+(previous?.resendAt ?? now), previous && previous.sends >= maxSends ? +previous.sendWindowEndsAt : +now);
    return { retryAfter: Math.max(1, Math.ceil((permittedAt - +now) / 1000)) };
  }

  const address = { ...config.credentials, Phone: '0' + phone.slice(3), RequestId: challengeId };
  if (sms) {
    const content = sms.template.replaceAll('{otp}', code);
    await dispatch({ endpoint: 'SendMultipleMessage_V4_post_json/', body: {
      ...address, Brandname: sms.brand, Content: content, SmsType: '2', IsUnicode: /[^\x00-\x7f]/.test(content) ? '1' : '0',
    } }, channel);
  } else if (zalo) {
    await dispatch({ endpoint: 'SendZaloMessage_V6/', body: {
      ...address, OAID: zalo.oaId, TempID: zalo.templateId, TempData: { [zalo.otpField]: code },
    } }, channel);
  }
  return { retryAfter: 0, resendAfterSeconds: resendSeconds };
}

function invalidCode() {
  return new BadRequestException('Mã OTP không đúng hoặc đã hết hạn. Hãy kiểm tra mã hoặc yêu cầu mã mới.');
}

export async function checkRegistrationOtp(phone: string, code?: string): Promise<PhoneProof | undefined> {
  if (!required()) return undefined;
  if (!registrationOtpOptions().channels.length) throw new ServiceUnavailableException(unavailable);
  if (!code) throw new BadRequestException('Hãy nhập mã OTP gửi đến số điện thoại của bạn.');
  const key = digest(`phone:${phone}`);
  const challenge = await RegistrationPhoneOtp.findOneAndUpdate({ _id: key,
    expiresAt: { $gt: new Date() }, attempts: { $lt: maxAttempts } }, { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
  if (!challenge) throw invalidCode();
  const expected = Buffer.from(digest(`${key}:${challenge.challengeId}:${code}`), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(challenge.codeDigest, 'hex'))) throw invalidCode();
  return { key, challengeId: challenge.challengeId };
}

export async function consumeRegistrationOtp(proof: PhoneProof | undefined, session: ClientSession) {
  if (!proof) return undefined;
  const verifiedAt = new Date();
  const result = await RegistrationPhoneOtp.deleteOne({ _id: proof.key, challengeId: proof.challengeId,
    expiresAt: { $gt: verifiedAt } }, { session });
  if (!result.deletedCount) throw invalidCode();
  return verifiedAt;
}
