import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';

test('owner issues branch-only counter logins, checks out and revokes all sessions', { timeout: 60000 }, async () => {
  const uri = new URL(process.env.TEST_DATABASE_URL!);
  assert.match(uri.pathname, /^\/[a-z0-9_-]+_test$/i);
  uri.pathname = '/counter_' + randomBytes(6).toString('hex') + '_test';
  const port = process.env.TEST_COUNTER_ACCOUNTS_PORT || '14139';
  const origin = 'http://127.0.0.1:' + port;
  const client = new mongoose.mongo.MongoClient(uri.toString());
  const env = { PATH: process.env.PATH, NODE_ENV: 'test', MONGODB_URI: uri.href, JWT_SECRET: randomBytes(32).toString('hex'),
    PORT: port, WEB_ORIGIN: origin, BIND_HOST: '127.0.0.1' };
  const password = randomBytes(16).toString('hex');
  const username = 'cashier.03';
  const form = (profile: object) => {
    const data = new FormData();
    data.set('profile', JSON.stringify(profile));
    data.set('avatar', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMioAAAAASUVORK5CYII=', 'base64')],
      { type: 'image/png' }), 'staff.png');
    return data;
  };
  async function call(path: string, status: number, token?: string, body?: unknown, method = body ? 'POST' : 'GET', cookie?: string) {
    const response = await fetch(origin + '/api/v1' + path, {
      method, headers: { Origin: origin, 'Idempotency-Key': randomUUID(),
        ...(token && { Authorization: 'Bearer ' + token }), ...(cookie && { Cookie: cookie }),
        ...(!(body instanceof FormData) && { 'Content-Type': 'application/json' }) },
      body: body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + response.status + ' ' + (result.message ?? ''));
    return { result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const start = (file: string) => spawn(process.execPath, ['--import', 'tsx', file], { env, stdio: 'ignore' });
  const seed = start('src/jobs/seed.ts');
  assert.equal((await once(seed, 'exit'))[0], 0);
  const server = start('src/main.ts');
  const closed = once(server, 'exit');
  try {
    for (let i = 0; i < 75; i++) {
      if (await call('/health', 200).catch(() => null)) break;
      await delay(150);
    }
    const phone = '0901234504';
    await call('/auth/register', 201, undefined, { name: 'Owner', phone, password, citizenId: '000000000004', issuedOn: '2025-05-01' });
    const owner = (await call('/auth/login', 201, undefined, { phone, password })).result.accessToken;
    const location = { latitude: 21.0278, longitude: 105.8342, radiusMeters: 100 };
    const store = (await call('/tenants', 201, owner, { name: 'Store', branch: { name: 'A', mode: 'RETAIL', location } })).result;
    const tenantId = store.id;
    const branchId = store.branches[0].id;
    const branches = '/tenants/' + tenantId + '/branches';
    const other = (await call(branches, 201, owner, { name: 'B', mode: 'RETAIL', location })).result.id;
    const root = branches + '/' + branchId;
    const product = (await call(root + '/products', 201, owner, { name: 'Test coffee',
      variants: [{ sku: 'SKU-TEST', barcode: '0893123456789', basePrice: 25000, costPrice: 12000 }] })).result;
    const staff = root + '/staff';
    const profile = { staffName: 'Jane', citizenId: '000000000005', role: 'CASHIER', branchIds: [branchId] };
    const credentials = { username, password, branchId };
    await call(staff, 400, owner, form({ ...profile, counterAccount: { ...credentials, branchId: other } }));
    const member = (await call(staff, 201, owner, form({ ...profile, counterAccount: credentials }))).result;
    const edit = staff + '/' + member.id;
    assert.equal(member.counterBranchId, branchId);
    assert.equal(member.passwordHash, undefined);
    const manager = { email: 'qa-manager@example.com', password };
    await call(staff, 201, owner, form({ role: 'MANAGER', branchIds: [branchId], email: manager.email,
      account: { name: 'Manager', password }, citizenId: '000000000006' }));
    const managerToken = (await call('/auth/login', 201, undefined, manager)).result.accessToken;
    await call(edit, 403, managerToken, { counterAccount: null }, 'PATCH');
    const list = (await call(staff + '?accountActions=true&q=cashier.03', 200, owner)).result;
    assert.equal(list[0].user.counterUsername, username);
    assert.equal(list[0].user.passwordHash, undefined);
    await call(staff, 409, owner, form({ ...profile, citizenId: '000000000007', counterAccount: { ...credentials, username: username.toUpperCase() } }));
    const login = async (value = password, status = 201) => call('/auth/login', status, undefined, { username: username.toUpperCase(), password: value });
    const first = await login();
    const refreshed = await call('/auth/refresh', 201, undefined, undefined, 'POST', first.cookie);
    const cashier = refreshed.result.accessToken;
    assert.deepEqual((await call('/auth/site-account', 200, undefined, undefined, 'GET', refreshed.cookie)).result, { name: 'Jane' });
    const me = (await call('/auth/me', 200, cashier)).result;
    assert.equal(me.counterOnly, true);
    assert.deepEqual(me.staffMode, { tenantId, branchId });
    assert.deepEqual((await call(branches, 200, cashier)).result.map((b: { id: string }) => b.id), [branchId]);
    assert.equal((await call('/tenants', 200, cashier)).result[0].role, 'CASHIER');
    await call('/auth/work-mode', 403, cashier, { mode: 'MANAGEMENT', password });
    await call('/auth/branch-access', 403, cashier, { tenantId, branchId: other, password });
    await call('/tenants', 403, cashier, { name: 'Other', branch: { name: 'Test', mode: 'RETAIL', location } });
    await call('/tenants/owner-performance', 403, cashier);
    await call('/desktop-cloud/key', 403, cashier);
    await call(branches + '/' + other + '/products', 403, cashier);
    await call(root + '/warehouse/items', 403, cashier);
    await call(staff, 403, cashier);
    await call(root + '/products', 200, cashier);
    const sale = (await call(root + '/checkout', 201, cashier, { items: [{ variantId: product.variants[0].id, quantity: 1 }],
      method: 'CASH', expectedTotal: 25000 })).result;
    assert.equal(sale.payment.amount, 25000);
    await call(edit, 400, owner, { role: 'MANAGER' }, 'PATCH');
    const newPassword = randomBytes(18).toString('hex');
    await call(edit, 200, owner, { counterAccount: { ...credentials, password: newPassword } }, 'PATCH');
    await call('/auth/me', 401, cashier);
    await call('/auth/refresh', 401, undefined, undefined, 'POST', refreshed.cookie);
    await login(password, 401);
    const second = await login(newPassword);
    await call(edit, 400, owner, { branchIds: [other] }, 'PATCH');
    await call(edit, 200, owner, { branchIds: [other, branchId], counterAccount: { username, branchId: other } }, 'PATCH');
    await call('/auth/me', 401, second.result.accessToken);
    const reassigned = (await login(newPassword)).result.accessToken;
    assert.deepEqual((await call(branches, 200, reassigned)).result.map((b: { id: string }) => b.id), [other]);
    await call(root + '/products', 403, reassigned);
    await call(branches + '/' + other + '/products', 200, reassigned);
    await call(edit, 200, owner, { disabled: true }, 'PATCH');
    await call(branches + '/' + other + '/products', 401, reassigned);
    await login(newPassword, 401);
    await call(edit, 200, owner, { disabled: false }, 'PATCH');
    const third = await login(newPassword);
    await call(edit, 200, owner, { counterAccount: null }, 'PATCH');
    await call('/auth/me', 401, third.result.accessToken);
    await login(newPassword, 401);
    await call(edit, 200, owner, { counterAccount: credentials }, 'PATCH');
    const fourth = await login();
    await call(edit, 200, owner, undefined, 'DELETE');
    await call('/auth/me', 401, fourth.result.accessToken);
    await login(password, 401);
    const logs = await client.db().collection('auditlogs').find().toArray();
    assert.ok(logs.length);
    assert.ok(!JSON.stringify(logs).includes(password) && !JSON.stringify(logs).includes(newPassword));
  } finally {
    if (server.exitCode === null) server.kill();
    await closed;
    await client.db().dropDatabase();
    await client.close();
  }
});
