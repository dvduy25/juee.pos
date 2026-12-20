// Only exercises an API child process and a throwaway MongoDB on this machine.
// No configurable target URL or production credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Agent, request as send } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hash } from 'argon2';
import mongoose from 'mongoose';
import { freePort, isolatedDatabase, stop } from '../../scripts/test-local.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const id = () => new mongoose.Types.ObjectId();
const hex = n => randomBytes(n).toString('hex');
const userCount = 1000;
const location = { latitude: 21.028, longitude: 105.834, radiusMeters: 100 };
const position = () => ({ latitude: location.latitude, longitude: location.longitude, accuracy: 5, measuredAt: Date.now() });
const amount = 25000;

// 100 branch-only cashiers, 100 restaurant owners on the kitchen screen, 800 guests.
async function fixtures(db, request) {
  const docs = {};
  const put = (name, row) => (docs[name] ??= []).push(row);
  const users = [];
  const password = hex(16);
  const passwordHash = await hash(password);
  const expiresAt = new Date(Date.now() + 3600000);
  for (let i = 0; i < userCount / 10; i++) {
    for (const mode of ['RETAIL', 'RESTAURANT']) {
      const tenantId = id(), branchId = id(), userId = id(), variantId = id();
      const scope = { tenantId, branchId };
      const retail = mode === 'RETAIL';
      const credentials = retail ? { username: 'cashier-' + i } : { email: 'kitchen' + i + '@example.com' };
      const base = '/tenants/' + tenantId + '/branches/' + branchId;
      put('Tenant', { _id: tenantId, name: 'Cửa hàng ' + i });
      put('Branch', { _id: branchId, tenantId, name: 'Chi nhánh ' + i, mode, location, tableQrOrdering: true, tableQrRequiresApproval: false });
      put('Subscription', { tenantId, planVersionId: id(), status: 'ACTIVE' });
      put('User', { _id: userId, passwordHash, name: 'User ' + i, ...(retail ?
        { counterUsername: credentials.username, managedByTenantId: tenantId } : credentials) });
      put('Membership', { tenantId, userId, ...(retail ?
        { branchIds: [branchId], role: 'CASHIER', counterBranchId: branchId } : { branchIds: [], role: 'OWNER' }) });
      for (let j = 0; j < 20; j++) {
        const productId = id(), stock = retail && !j ? id() : undefined;
        const name = 'Sản phẩm ' + j;
        if (stock) put('warehouseitems', { _id: stock, ...scope, name, code: 'TEST', unit: 'cái', onHand: 100000, revision: 0, minimum: 0, lots: [{ quantity: 100000 }] });
        put('products', { _id: productId, tenantId, name, status: 'ACTIVE', productType: retail ? 'RETAIL' : 'FOOD',
          ...(stock && { retailBranchId: branchId, warehouseItemId: stock }) });
        put('productvariants', { _id: !j ? variantId : id(), tenantId, productId, sku: 'SKU-' + j, basePrice: amount, costPrice: 12000 });
      }
      users.push({ role: retail ? 'cashier' : 'kitchen', credentials, base, variantId });
      if (retail) continue;
      for (let j = 0; j < 8; j++) {
        const tableId = id(), service = id(), qrToken = hex(20), token = hex(32), nameKey = hex(32);
        put('diningtables', { _id: tableId, ...scope, sessionId: service, name: 'Bàn ' + j, qrToken });
        put('tablesessions', { _id: service, ...scope, tableIds: [tableId], status: 'OPEN', guestCount: 1, qrGuestNameKey: nameKey });
        put('guestsessions', { ...scope, tableId, tableSessionId: service, nameKey, expiresAt, tokenHash: createHash('sha256').update(token).digest('hex') });
        users.push({ role: j === 0 ? 'guestOrder' : j < 3 ? 'menu' : 'activity', menu: '/guest/menu/' + tenantId + '/' + qrToken,
          variantId, authorization: 'Guest ' + token });
      }
    }
  }
  for (const [name, rows] of Object.entries(docs)) await db.collection(name).insertMany(rows);
  const staff = users.filter(user => user.credentials);
  for (let i = 0; i < staff.length; i += 4) {
    await Promise.all(staff.slice(i, i + 4).map(async user => {
      const result = await request(users.indexOf(user), '/auth/login', '', { ...user.credentials, password });
      assert.equal(result.status, 201);
      user.authorization = 'Bearer ' + result.json.accessToken;
    }));
  }
  return users;
}

function stats(rows) {
  const ms = rows.map(row => row.ms).sort((a,b) => a-b);
  const p = n => ms[Math.ceil(n * ms.length) - 1];
  const codes = {};
  for (const { status } of rows) codes[status] = (codes[status] ?? 0) + 1;
  return { requests: rows.length, codes, p50: p(.5), p95: p(.95), p99: p(.99), max: p(1) };
}

async function measure(users, request, label, rounds, shared = false) {
  const rows = [];
  let active = 0, peak = 0;
  const start = performance.now();
  await Promise.all(users.map(async (user, index) => {
    const { role, base, variantId, menu, authorization } = user;
    for (let n = 0; n < rounds; n++) {
      if (rounds > 1) await delay(Math.max(0, start + (n + index / users.length) * 5000 - performance.now()));
      const write = n % 6 === 0;
      const operation = shared ? 'sharedMenu' : role === 'cashier' ? write ? 'checkout' : 'catalog'
        : role === 'guestOrder' && !write ? 'activity' : role;
      const path = { sharedMenu: users[3].menu, menu, guestOrder: '/guest/orders', activity: '/guest/activity',
        kitchen: base + '/kitchen/tickets?queue=active', checkout: base + '/checkout', catalog: base + '/products?productType=RETAIL' }[operation];
      const items = [{ variantId: String(variantId), quantity: 1 }];
      const body = operation === 'checkout' ? { items, method: 'CASH', expectedTotal: amount }
        : operation === 'guestOrder' ? { items, position: position() } : undefined;
      peak = Math.max(peak, ++active);
      const then = performance.now();
      try {
        const { status, json } = await request(shared ? -1 : index, path, shared ? '' : authorization, body);
        const valid = operation === 'checkout' ? Number(json.payment?.amount) === amount :
          operation === 'guestOrder' ? json.status === 'ACCEPTED' && Number(json.totalAmount) === amount :
          operation === 'menu' || shared ? json.products?.length > 0 :
          operation === 'activity' ? Array.isArray(json.orders) && !!json.payment : Array.isArray(json);
        rows.push({ operation, ms: Math.round(performance.now()-then), status: status < 300 && !valid ? 'invalid' : status });
      } catch (error) {
        rows.push({ operation, ms: Math.round(performance.now()-then), status: error.code || error.name });
      } finally { active--; }
    }
  }));
  const elapsed = (performance.now()-start)/1000;
  console.log(JSON.stringify({ label, peak, seconds: +elapsed.toFixed(2), requestsPerSecond: +(rows.length/elapsed).toFixed(1),
    total: stats(rows), operations: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.operation)).map(([k,v]) => [k, stats(v)])) }));
  if (!shared && rows.some(row => ![200,201].includes(row.status))) process.exitCode = 1;
  return rows;
}

await isolatedDatabase(async uri => {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const env = { PATH: process.env.PATH, NODE_ENV: 'test', PORT: String(port), WEB_ORIGIN: origin, BIND_HOST: '127.0.0.1',
    MONGODB_URI: uri, JWT_SECRET: hex(32), TRUST_PROXY_HOPS: '1' };
  const seed = spawn(process.execPath, ['dist/jobs/seed.js'], { cwd, env, stdio: 'inherit' });
  assert.equal((await once(seed, 'exit'))[0], 0);
  const server = spawn(process.execPath, ['dist/main.js'], { cwd, env, stdio: ['ignore', 'ignore', 'inherit'] });
  const client = new mongoose.mongo.MongoClient(uri);
  // The API child is bound solely to loopback. Each virtual device gets one synthetic address.
  const agents = Array.from({ length: userCount }, () => new Agent({ keepAlive: true, maxSockets: 1 }));
  const sharedAgent = new Agent({ keepAlive: true, maxSockets: 50 });
  function request(index, path, auth, body, cold = false) {
    return new Promise((resolve, reject) => {
      const call = send(origin + '/api/v1' + path, {
        method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(30000),
        agent: cold ? false : index < 0 ? sharedAgent : agents[index],
        headers: { Origin: origin, 'X-Forwarded-For': index < 0 ? '192.0.2.1' : '198.18.' + Math.floor(index / 250) + '.' + (1 + index % 250),
          ...(auth && { Authorization: auth }), ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }) },
      }, response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => text += chunk);
        response.on('error', reject);
        response.on('end', () => {
          try { resolve({ status: response.statusCode, json: JSON.parse(text) }); }
          catch (error) { reject(error); }
        });
      });
      call.on('error', reject);
      call.end(body && JSON.stringify(body));
    });
  }
  try {
    for (let n = 0; n < 75; n++) {
      if (server.exitCode !== null) throw new Error('Test API exited');
      if ((await request(0, '/health').catch(() => null))?.json.ok) break;
      if (n === 74) throw new Error('Test API unavailable');
      await delay(200);
    }
    const db = client.db();
    const users = await fixtures(db, request);
    assert.equal(users.length, userCount);
    console.log('Ready ' + users.length);
    const cold = await measure(users, (index, path, auth, body) => request(index, path, auth, body, true), 'cold', 1);
    // Avoid mistaking OS connection backlog limits for the cost of processing an active session.
    for (let i = 0; i < users.length; i += 25) {
      await Promise.all(users.slice(i, i+25).map(async (_, j) => {
        // Warmup is outside measurements. Replace stale sockets from the login phase.
        const response = await request(i+j, '/health').catch(async () => {
          await delay(150);
          return request(i+j, '/health');
        });
        assert.equal(response.json.ok, true);
      }));
    }
    const burst = await measure(users, request, 'connected', 1);
    const steady = await measure(users, request, 'paced', 12);
    const shared = await measure(users, request, 'shared-ip', 1, true);
    assert.ok(shared.every(row => row.status === 200 || row.status === 429));
    const samples = [...cold, ...burst, ...steady];
    const success = op => samples.filter(row => row.operation === op && row.status === 201).length;
    const payments = await db.collection('payments').countDocuments();
    const tickets = await db.collection('kitchentickets').countDocuments();
    const stock = (await db.collection('warehouseitems').find().toArray()).reduce((n, item) => n + item.onHand, 0);
    console.log(JSON.stringify({ payments, tickets, stockSold: (10000000-stock)/1000 }));
    assert.equal(payments, success('checkout'));
    assert.equal(tickets, success('guestOrder'));
    assert.equal(stock, 10000000 - 1000 * payments);
  } finally {
    sharedAgent.destroy();
    for (const agent of agents) agent.destroy();
    await client.close();
    await stop(server);
  }
});
