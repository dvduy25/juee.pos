import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { hash, verify } from 'argon2';
import mongoose from 'mongoose';
import { authenticator } from 'otplib';

function smtpCapture(messages: string[]) {
  return createServer(socket => {
    socket.setEncoding('utf8');
    let buffer = '';
    let mail: string[] | undefined;
    socket.on('error', () => socket.destroy());
    socket.write('220 localhost SMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\r\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (mail) {
          if (line === '.') {
            messages.push(mail.join('\r\n'));
            mail = undefined;
            socket.write('250 Accepted\r\n');
          } else mail.push(line);
        } else if (line === 'DATA') {
          mail = [];
          socket.write('354 End with a period\r\n');
        } else if (line === 'QUIT') {
          socket.end('221 Goodbye\r\n');
        } else socket.write('250 OK\r\n');
      }
    });
  });
}

async function waitUntil(check: () => boolean | Promise<boolean>, message: string) {
  for (let n = 0; n < 80; n++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(message);
}

test('local admin must verify email and Authenticator in order before resetting the password', { timeout: 75_000 }, async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use an isolated MongoDB replica set with a database ending in _test.');
  const uri = new URL(process.env.TEST_DATABASE_URL);
  assert.match(uri.pathname, /^\/[a-z0-9_-]+_test$/i);
  const database = `juee_admin_recovery_${randomBytes(5).toString('hex')}_test`;
  uri.pathname = '/' + database;
  const port = process.env.TEST_ADMIN_RECOVERY_PORT ?? '14127';
  const origin = 'http://127.0.0.1:3002';
  const base = `http://127.0.0.1:${port}/api/v1`;
  const client = await new mongoose.mongo.MongoClient(uri.href).connect();
  const db = client.db(database);
  const messages: string[] = [];
  const smtp = smtpCapture(messages);
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  const address = smtp.address();
  assert.ok(address && typeof address !== 'string');
  const signingKey = randomBytes(32).toString('hex');
  const server = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts', '--local-admin'], { stdio: 'ignore', env: {
    ...process.env, NODE_ENV: 'test', JWT_SECRET: signingKey, MONGODB_URI: uri.href,
    JUEE_LOCAL_DESKTOP: 'false', ADMIN_WEB_ORIGIN: origin, ADMIN_API_PORT: port,
    SMTP_URL: `smtp://127.0.0.1:${address.port}`, MAIL_FROM: 'no-reply@example.test',
  } });
  const exited = once(server, 'exit');
  const email = 'admin@example.test';
  const password = 'test-only-original-password';
  const newPassword = 'test-only-recovered-password';
  const secret = authenticator.generateSecret(20);
  const tokenCollection = db.collection('AccountToken');
  const otpKind = 'RESET_ADMIN_PASSWORD_OTP';
  const verifyEmail = 'reset-password/verify-email';
  const verifyAuthenticator = 'reset-password/verify-authenticator';
  let recoveryCookie = '';
  function codeFromMail(mail: string) {
    const text = mail.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, value) => String.fromCharCode(parseInt(value, 16)));
    const match = /\bOTP: (\d{6})\r?\n/.exec(text);
    assert.ok(match, 'The recovery email must include a six-digit OTP');
    assert.ok(!text.includes('/reset-password#token='));
    return match[1];
  }
  async function post(route: string, body: unknown, status: number, requestOrigin = origin, cookie = recoveryCookie) {
    const response = await fetch(base + '/admin-auth/' + route, { method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { Origin: requestOrigin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
    const result = await response.text();
    assert.equal(response.status, status, result);
    const proof = response.headers.getSetCookie().find(item => item.startsWith('juee_admin_password_recovery='));
    if (proof) {
      assert.match(proof, /Path=\/api\/v1\/admin-auth\/reset-password/);
      assert.match(proof, /HttpOnly/);
      assert.match(proof, /SameSite=Strict/);
      recoveryCookie = proof.split(';')[0];
    }
    return result ? JSON.parse(result) : undefined;
  }

  try {
    await tokenCollection.createIndex({ userId: 1, kind: 1 }, { unique: true });
    const { insertedId: userId } = await db.collection('User').insertOne({ name: 'Quản trị thử', email, passwordHash: await hash(password) });
    const grant = await db.collection('PlatformGrant').insertOne({ userId, totpSecret: secret, permissions: ['platform.admin', 'platform.read'] });
    await db.collection('User').insertOne({ name: 'Khách thử', email: 'customer@example.test' });
    await db.collection('Session').insertOne({ userId, surface: 'admin', mfa: true, refreshHash: randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + 600_000) });
    await waitUntil(async () => Boolean((await fetch(base + '/health', { signal: AbortSignal.timeout(1000) }).catch(() => null))?.ok),
      'The isolated Admin API did not start');

    await post('forgot-password', { email }, 403, 'https://example.test');
    assert.deepEqual(await post('forgot-password', { email: 'customer@example.test' }, 202), { ok: true });
    assert.deepEqual(await post('forgot-password', { email: 'missing@example.test' }, 202), { ok: true });
    assert.deepEqual(await post('forgot-password', { email }, 202), { ok: true });
    await waitUntil(() => messages.length > 0, 'The admin recovery email was not received');
    await post('forgot-password', { email }, 202);
    assert.match(messages[0], /To: admin@example\.test/);
    const code = codeFromMail(messages[0]);
    const digest = createHmac('sha256', signingKey).update(`admin-reset-otp:${email}:${code}`).digest('hex');
    const stored = await tokenCollection.findOne({ kind: otpKind, digest });
    assert.ok(stored);
    assert.deepEqual(stored.userId, userId);
    assert.equal(stored.recipientEmail, email);
    assert.equal(+stored.expiresAt - +stored.issuedAt, 10 * 60_000);
    assert.equal(await tokenCollection.countDocuments(), 1);

    const legacyToken = randomBytes(32).toString('hex');
    await tokenCollection.insertOne({ userId, kind: 'RESET_PASSWORD', digest: createHash('sha256').update(legacyToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000), attempts: 0 });
    const invalidCode = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    await post(verifyAuthenticator, { otp: authenticator.generate(secret) }, 410);
    await post('reset-password', { password: newPassword }, 410);
    await tokenCollection.updateOne({ digest }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await post(verifyEmail, { email, code }, 400);
    await tokenCollection.updateOne({ digest }, { $set: { expiresAt: stored.expiresAt } });
    for (let attempts = 0; attempts < 5; attempts++) {
      await post(verifyEmail, { email, code: invalidCode }, 400);
    }
    assert.equal((await tokenCollection.findOne({ digest }))?.attempts, 5);
    await post(verifyEmail, { email, code }, 400);
    assert.equal(messages.length, 1);
    await tokenCollection.updateOne({ digest }, { $set: { issuedAt: new Date(Date.now() - 61_000) } });
    await post('forgot-password', { email }, 202);
    await waitUntil(() => messages.length === 2, 'The replacement email OTP was not received');
    const nextCode = codeFromMail(messages[1]);
    await post(verifyEmail, { email, code: nextCode }, 200);
    const emailProof = recoveryCookie;
    assert.match(emailProof, /^juee_admin_password_recovery=[a-f0-9]{64}$/);
    await post(verifyEmail, { email, code: nextCode }, 400);
    await post('reset-password', { password: newPassword }, 410);

    const nearExpiry = Date.now() % 30_000;
    if (nearExpiry > 26_000) await delay(30_100 - nearExpiry);
    const otp = authenticator.generate(secret);
    const invalidOtp = String((Number(otp) + 1) % 1_000_000).padStart(6, '0');
    await post(verifyAuthenticator, { otp: invalidOtp }, 401);
    await post('reset-password', { password: newPassword }, 410);
    await post(verifyAuthenticator, { otp }, 200);
    const passwordProof = recoveryCookie;
    assert.notEqual(passwordProof, emailProof);
    assert.ok(await verify((await db.collection('User').findOne({ _id: userId }))?.passwordHash, password));
    assert.equal(await db.collection('Session').countDocuments({ userId }), 1);
    await post('reset-password', { password: newPassword }, 410, origin, emailProof);
    await post('reset-password', { password: newPassword }, 200);
    await post('reset-password', { password: newPassword }, 410, origin, passwordProof);
    assert.equal(await db.collection('Session').countDocuments({ userId }), 0);
    assert.equal(await tokenCollection.countDocuments({ userId }), 0);
    assert.equal(await db.collection('AdminAuditLog').countDocuments({ actorId: userId, action: 'ADMIN_RESET_PASSWORD' }), 1);
    const changed = await db.collection('User').findOne({ _id: userId });
    assert.ok(await verify(changed?.passwordHash, newPassword));
    assert.equal(await verify(changed?.passwordHash, password), false);
    const changedGrant = await db.collection('PlatformGrant').findOne({ _id: grant.insertedId });
    assert.equal(changedGrant?.totpSecret, secret);
    await waitUntil(() => messages.length === 3, 'The password change notification was not received');
    assert.match(messages[2], /To: admin@example\.test/);
    assert.ok(!messages[2].includes(newPassword));

    await delay(Math.max(0, (changedGrant?.lastOtpStep + 1) * 30_000 + 50 - Date.now()));
    await post('login', { email, password, otp: authenticator.generate(secret) }, 401);
    assert.ok((await post('login', { email, password: newPassword, otp: authenticator.generate(secret) }, 201)).accessToken);
  } finally {
    if (server.exitCode === null) server.kill();
    await exited;
    await new Promise<void>(resolve => smtp.close(() => resolve()));
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
