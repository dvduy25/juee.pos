import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from 'argon2';
import mongoose from 'mongoose';
import { authenticator } from 'otplib';

test('local admin reviews subscription transfers and revokes individual customer sessions without exposing secrets', { timeout: 45_000 }, async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use an isolated MongoDB replica set with a database ending in _test.');
  const uri = new URL(process.env.TEST_DATABASE_URL);
  assert.match(uri.pathname, /^\/[a-z0-9_-]+_test$/i);
  const database = `juee_platform_support_${randomBytes(5).toString('hex')}_test`;
  uri.pathname = '/' + database;
  const port = process.env.TEST_ADMIN_SUPPORT_PORT ?? '14117';
  const origin = 'http://127.0.0.1:3002';
  const api = `http://127.0.0.1:${port}/api/v1`;
  const client = await new mongoose.mongo.MongoClient(uri.href).connect();
  const db = client.db(database);
  const server = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts', '--local-admin'], { stdio: 'ignore', env: {
    ...process.env, NODE_ENV: 'test', JWT_SECRET: randomBytes(32).toString('hex'), MONGODB_URI: uri.href,
    JUEE_LOCAL_DESKTOP: 'false', ADMIN_WEB_ORIGIN: origin, ADMIN_API_PORT: port,
  } });
  const exited = once(server, 'exit');
  const password = 'test-only-admin-password';
  async function call(path: string, expected: number, token?: string, body?: unknown, requestOrigin = origin) {
    const response = await fetch(api + path, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
      headers: { Origin: requestOrigin, 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, expected, text);
    return JSON.parse(text);
  }
  async function admin(write: boolean) {
    const email = write ? 'writer@example.test' : 'reader@example.test';
    const token = authenticator.generateSecret();
    const user = await db.collection('User').insertOne({ name: write ? 'Quản trị viên' : 'Tài khoản chỉ xem', email, passwordHash: await hash(password) });
    await db.collection('PlatformGrant').insertOne({ userId: user.insertedId, totpSecret: token,
      permissions: ['platform.admin', 'platform.read', ...(write ? ['platform.write'] : [])] });
    return (await call('/admin-auth/login', 201, undefined, { email, password, otp: authenticator.generate(token) })).accessToken as string;
  }
  try {
    for (let n = 0; n < 60; n++) {
      if ((await fetch(api + '/health').catch(() => undefined))?.ok) break;
      await delay(150);
    }
    assert.deepEqual(await call('/admin-auth/ready', 200), { service: 'juee-local-admin' });
    const writer = await admin(true);
    const reader = await admin(false);
    await call('/admin-auth/passkeys/register/options', 401, undefined, {}, 'http://localhost:3002');
    await call('/admin-auth/passkeys/login/options', 403, undefined, {});
    const passkeyOptions = await call('/admin-auth/passkeys/login/options', 201, undefined, {}, 'http://localhost:3002');
    assert.equal(passkeyOptions.rpId, 'localhost');
    assert.equal(passkeyOptions.userVerification, 'required');
    assert.deepEqual(await call('/admin-auth/passkeys', 200, writer), []);
    assert.equal((await call('/admin-auth/me', 200, reader)).platformWrite, false);
    const tenant = await db.collection('Tenant').insertOne({ name: 'Cửa hàng thử nghiệm' });
    const demo = await db.collection('Tenant').insertOne({ name: 'Dữ liệu mẫu', demoMode: 'RESTAURANT' });
    const customer = await db.collection('User').insertOne({ name: 'Khách thử', registrationPhone: '+84901234901', registrationPhoneVerifiedAt: new Date() });
    const customerId = String(customer.insertedId);
    const branch = await db.collection('Branch').insertOne({ tenantId: tenant.insertedId, name: 'Nhà hàng thử', mode: 'RESTAURANT',
      bankAccount: { bank: '970000', account: '1111111111', holder: 'Người nhận thử' }, tableQrOrdering: true,
      location: { latitude: 10, longitude: 107, radiusMeters: 100 }, onlineBookingEnabled: true, onlineBookingPaused: true });
    const fixtures = await db.collection('Session').insertMany(Array.from({ length: 2 }, () => ({ userId: customer.insertedId, surface: 'customer',
      refreshHash: randomBytes(32).toString('hex'), createdAt: new Date(), expiresAt: new Date(Date.now() + 3600000) })));
    const users = await call(`/platform/users?q=${customerId}`, 200, reader);
    assert.equal(users.items[0].id, customerId);
    assert.ok(users.items[0].registrationPhoneVerifiedAt);
    const sessions = await call(`/platform/users/${customerId}/sessions`, 200, reader);
    assert.equal(sessions.total, 2);
    assert.equal('refreshHash' in sessions.items[0], false);
    const revoke = `/platform/users/${customerId}/sessions/${fixtures.insertedIds[0]}/revoke`;
    await call(revoke, 403, reader, { reason: 'Kiểm tra quyền chỉ xem' });
    await call(revoke, 201, writer, { reason: 'Khách yêu cầu thu hồi một phiên' });
    assert.equal((await call(`/platform/users/${customerId}/sessions`, 200, reader)).total, 1);
    const log = (await call(`/platform/audit-logs?targetId=${customerId}&from=2020-01-01`, 200, reader)).items[0];
    assert.equal(log.action, 'USER_REVOKE_SESSION');
    assert.equal((await call(`/platform/audit-logs/${log.id}`, 200, reader)).auditAfter.revokedSessionId, String(fixtures.insertedIds[0]));
    const profile = await call(`/platform/branches/${branch.insertedId}`, 200, reader);
    assert.equal(profile.branchSettings.booking, 'PAUSED');
    assert.equal(profile.branchSettings.bankConfigured, true);
    assert.equal('bankAccount' in profile || 'location' in profile, false);
    assert.equal((await call('/platform/tenants?kind=demo', 200, reader)).items[0].id, String(demo.insertedId));
    assert.equal((await call('/platform/revenue', 200, reader)).tenants, 1);
    const transfer = await db.collection('incomingtransfers').insertOne({ provider: 'SEPAY', transactionId: 'transfer-test',
      status: 'REVIEW', reviewReason: 'Sai số tiền', tenantId: tenant.insertedId, checkoutId: new mongoose.Types.ObjectId(),
      amount: 110000, account: '1111111111', reference: 'SUB-TEST', createdAt: new Date() });
    const path = `/platform/transfers/${transfer.insertedId}`;
    assert.equal((await call('/platform/transfers?status=pending', 200, reader)).total, 1);
    assert.equal('account' in await call(path, 200, reader), false);
    await call(path + '/review', 403, reader, { reason: 'Không có quyền ghi' });
    await call(path + '/review', 201, writer, { reason: 'Đã kiểm tra giao dịch mẫu' });
    await call(path + '/review', 409, writer, { reason: 'Thử lặp lại xác nhận' });
    assert.equal((await call('/platform/transfers?status=reviewed', 200, reader)).total, 1);
    assert.equal(await db.collection('SaaSInvoice').countDocuments(), 0);
    const invoice = db.collection('SaaSInvoice');
    const local = new Date(Date.now() + 7 * 3600_000);
    const year = local.getUTCFullYear();
    const month = local.getUTCMonth();
    const midnight = new Date(Date.UTC(year, month, local.getUTCDate()) - 7 * 3600_000);
    await invoice.insertMany([
      { reference: 'PAID-TODAY', amountVnd: mongoose.mongo.Long.fromString('9007199254740993'), paidAt: midnight },
      { reference: 'PAID-LAST-YEAR', amountVnd: 3000, paidAt: new Date(Date.UTC(year, 0, 1) - 7 * 3600_000 - 1) },
      { reference: 'UNPAID', amountVnd: 4000 },
    ]);
    const income = await call('/platform/revenue', 200, reader);
    assert.deepEqual([income.today, income.month, income.year, income.totalCollected],
      ['9007199254740993', '9007199254740993', '9007199254740993', '9007199254743993']);
    assert.deepEqual(income.series.at(-1), { month: `T${month + 1}`, amount: '9007199254740993' });
    const notice = await call('/platform/notifications', 201, writer, { title: 'Bảo trì thử nghiệm', body: 'Nội dung mẫu',
      kind: 'MAINTENANCE', target: { type: 'all' }, reason: 'Thử thông báo nội bộ' });
    assert.equal(notice.recipients, 1);
    assert.equal((await call(`/platform/notifications/${notice.id}`, 200, reader)).body, 'Nội dung mẫu');
  } finally {
    if (server.exitCode === null) server.kill();
    await exited;
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
