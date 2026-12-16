import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { connectDatabase, transaction } from '../src/config/db';
import { RegistrationPhoneOtp } from '../src/models';
import { checkRegistrationOtp, consumeRegistrationOtp, registrationOtpOptions, sendRegistrationOtp } from '../src/services/registration-otp';

test('registration verifies eSMS Zalo and SMS codes once and limits resends and guesses', { timeout: 20_000 }, async ({ mock }) => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Set TEST_DATABASE_URL to an isolated test replica set.');
  const uri = new URL(process.env.TEST_DATABASE_URL);
  assert.match(uri.pathname, /^\/[a-z0-9_-]+_test$/i);
  uri.pathname = uri.pathname.replace(/_test$/i, `_otp_${randomBytes(4).toString('hex')}_test`);
  process.env.MONGODB_URI = uri.toString();
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.REGISTRATION_OTP_REQUIRED = 'true';
  process.env.ESMS_API_KEY = 'test-api-key';
  process.env.ESMS_SECRET_KEY = 'test-secret';
  process.env.ESMS_SMS_BRANDNAME = 'Test';
  process.env.ESMS_SMS_OTP_TEMPLATE = '{otp} la ma OTP cua ban';
  process.env.ESMS_ZALO_OTP_TEMPLATE_ID = '1234';
  process.env.ESMS_ZALO_OA_ID = '5678';
  process.env.ESMS_ZALO_OTP_FIELD = 'otp';

  const sent: { url: string; phone: string; code: string }[] = [];
  mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const code = body.TempData?.otp ?? body.Content?.slice(0, 6);
    assert.match(code, /^\d{6}$/);
    sent.push({ url, phone: body.Phone, code });
    return Response.json({ CodeResult: '100' });
  });

  await connectDatabase();
  try {
    await RegistrationPhoneOtp.createIndexes();
    process.env.NODE_ENV = 'production';
    process.env.REGISTRATION_OTP_REQUIRED = 'false';
    assert.deepEqual(registrationOtpOptions(), { required: true, channels: ['ZALO', 'SMS'] });
    await assert.rejects(checkRegistrationOtp('+84901234580'), /Hãy nhập mã OTP/);
    delete process.env.ESMS_API_KEY;
    assert.deepEqual(registrationOtpOptions(), { required: true, channels: [] });
    await assert.rejects(checkRegistrationOtp('+84901234580'), /Kênh gửi mã OTP chưa sẵn sàng/);
    process.env.ESMS_API_KEY = 'test-api-key';
    const zaloPhone = '+84901234580';
    const smsPhone = '+84901234581';
    assert.deepEqual(await Promise.all([sendRegistrationOtp(zaloPhone, 'ZALO'), sendRegistrationOtp(zaloPhone, 'ZALO')])
      .then(results => results.map(result => Boolean(result.retryAfter)).sort()), [false, true]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /SendZaloMessage_V6\/$/);
    assert.equal(sent[0].phone, '0901234580');
    await assert.rejects(checkRegistrationOtp(smsPhone, sent[0].code), /Mã OTP không đúng/);
    const proof = await checkRegistrationOtp(zaloPhone, sent[0].code);
    assert.ok(await transaction(session => consumeRegistrationOtp(proof, session)) instanceof Date);
    await assert.rejects(transaction(session => consumeRegistrationOtp(proof, session)), /Mã OTP không đúng/);

    await sendRegistrationOtp(smsPhone, 'SMS');
    assert.match(sent[1].url, /SendMultipleMessage_V4_post_json\/$/);
    assert.equal(sent[1].phone, '0901234581');
    const wrong = sent[1].code === '000000' ? '111111' : '000000';
    for (let attempt = 0; attempt < 5; attempt++) {
      await assert.rejects(checkRegistrationOtp(smsPhone, wrong), /Mã OTP không đúng/);
    }
    await assert.rejects(checkRegistrationOtp(smsPhone, sent[1].code), /Mã OTP không đúng/);
    for (let request = 0; request < 4; request++) {
      await RegistrationPhoneOtp.updateMany({}, { resendAt: new Date(0) });
      assert.equal((await sendRegistrationOtp(smsPhone, 'SMS')).retryAfter, 0);
    }
    await RegistrationPhoneOtp.updateMany({}, { resendAt: new Date(0), expiresAt: new Date(0) });
    assert.ok((await sendRegistrationOtp(smsPhone, 'SMS')).retryAfter > 60);
    await assert.rejects(checkRegistrationOtp(smsPhone, sent.at(-1)?.code), /Mã OTP không đúng/);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
