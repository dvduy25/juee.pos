import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { hash } from 'argon2';
import mongoose from 'mongoose';

const cloudPort = process.env.TEST_DESKTOP_CLOUD_PORT || '14109';
const localPort = process.env.TEST_DESKTOP_APP_PORT || '14110';
const freshPort = process.env.TEST_FRESH_DESKTOP_PORT || '14111';
const downloadPort = process.env.TEST_WEB_DOWNLOAD_DESKTOP_PORT || '14112';
const cloud = 'http://127.0.0.1:' + cloudPort;
const local = 'http://127.0.0.1:' + localPort;
const fresh = 'http://127.0.0.1:' + freshPort;
const download = 'http://127.0.0.1:' + downloadPort;
const password = ' cloud backup test password ';
const identity = { name: 'Cửa hàng cloud thử', phone: '0901234587', citizenId: '000000000087', issuedOn: '2025-05-01', password };

async function request(origin: string, path: string, method = 'GET', payload?: unknown, authorization?: string, cookie?: string,
  headers?: Record<string, string>) {
  return fetch(origin + '/api/v1' + path, {
    method, signal: AbortSignal.timeout(20_000), headers: { Origin: origin,
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(authorization && { Authorization: 'Bearer ' + authorization }), ...(cookie && { Cookie: cookie }), ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function expectStatus(response: Response, status: number) {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body);
}

async function stop(server?: ChildProcess) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  const cutoff = setTimeout(() => server.kill('SIGKILL'), 3500).unref();
  server.kill();
  await exited.finally(() => clearTimeout(cutoff));
}

test('desktop restores private backups and synchronizes paid checkout after a network outage', { timeout: 160_000 }, async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Set TEST_DATABASE_URL to an isolated MongoDB replica set.');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.match(url.pathname, /^\/[a-z0-9_-]+_test$/i);
  const nonce = randomBytes(5).toString('hex');
  const cloudDb = `juee_cloud_${nonce}_test`;
  const desktopDb = `juee_desktop_${nonce}_test`;
  const controlDb = `juee_control_${nonce}_test`;
  const freshDb = `juee_fresh_${nonce}_test`;
  const freshControlDb = `juee_fresh_control_${nonce}_test`;
  const downloadDb = `juee_download_${nonce}_test`;
  const downloadControlDb = `juee_download_control_${nonce}_test`;
  const client = await new mongoose.mongo.MongoClient(url.href).connect();
  let cloudServer: ChildProcess | undefined;
  let desktopServer: ChildProcess | undefined;
  let freshServer: ChildProcess | undefined;
  let downloadServer: ChildProcess | undefined;
  let staged: string | undefined;
  let freshStaged: string | undefined;
  let downloadStaged: string | undefined;
  const secrets = new Map<string, string>();
  const launch = (db: string, origin: string, port: string, desktop = false, control = controlDb) => {
    const mongo = new URL(url);
    mongo.pathname = '/' + db;
    if (!secrets.has(db)) secrets.set(db, randomBytes(32).toString('hex'));
    return spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { stdio: 'ignore', env: {
      ...process.env, MONGODB_URI: mongo.href, NODE_ENV: 'test', WEB_ORIGIN: origin, PORT: port, BIND_HOST: '127.0.0.1',
      JWT_SECRET: secrets.get(db), JUEE_LOCAL_DESKTOP: String(desktop), JUEE_TEST_CLOUD_ORIGIN: cloud,
      JUEE_TEST_DESKTOP_CONTROL_DB: control, REGISTRATION_OTP_REQUIRED: 'false',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', ZALO_APP_ID: '', ZALO_APP_SECRET: '',
      ADMIN_WEB_ORIGIN: '', SECONDARY_WEB_ORIGIN: '', PUBLIC_ORDER_ORIGIN: '',
    } });
  };
  async function ready(origin: string) {
    for (let attempt = 0; attempt < 75; attempt++) {
      if ((await request(origin, '/health').catch(() => undefined))?.ok) return;
      await delay(200);
    }
    assert.fail('Test API did not start at ' + origin);
  }
  async function until(check: () => Promise<boolean>, message: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await delay(250);
    }
    assert.fail(message);
  }
  try {
    cloudServer = launch(cloudDb, cloud, cloudPort);
    desktopServer = launch(desktopDb, local, localPort, true);
    await Promise.all([ready(cloud), ready(local)]);
    const registered = await expectStatus(await request(local, '/auth/register', 'POST', identity), 201);
    assert.equal(await client.db(cloudDb).collection('User').countDocuments(), 1);
    assert.equal(await client.db(desktopDb).collection('User').countDocuments(), 0);
    const credentials = { phone: identity.phone, password };
    assert.equal((await request(local, '/auth/login', 'POST', { ...credentials, password: 'incorrect! password' })).status, 401);
    const signedIn = await request(local, '/auth/login', 'POST', credentials);
    const { accessToken: token } = await expectStatus(signedIn, 201);
    const refreshCookie = signedIn.headers.get('set-cookie')!.split(';')[0];
    assert.deepEqual(await expectStatus(await request(local, '/desktop-backups/setup', 'GET', undefined, token), 200), { state: 'none' });
    const business = await expectStatus(await request(local, '/tenants', 'POST', {
      name: 'Trước khi sao lưu', branch: { name: 'Quầy 1', mode: 'RETAIL' },
    }, token), 201);

    assert.equal((await request(cloud, '/desktop-cloud/key')).status, 401);
    assert.equal((await request(local, '/desktop-cloud/backup', 'GET', undefined, token)).status, 404);
    const cloudIdentity = await expectStatus(await request(cloud, '/auth/login', 'POST', credentials), 201);
    const webStore = await expectStatus(await request(cloud, '/tenants', 'POST', {
      name: 'Cửa hàng chỉ có trên web',
      branch: { name: 'Chi nhánh web', mode: 'RETAIL', location: { latitude: 10.77, longitude: 106.69, radiusMeters: 100 } },
    }, cloudIdentity.accessToken), 201);
    const cloudDbClient = client.db(cloudDb);
    const ownerId = new mongoose.Types.ObjectId(registered.id);
    const ownedId = new mongoose.Types.ObjectId(webStore.id);
    const branchId = new mongoose.Types.ObjectId(webStore.branches[0].id);
    const productId = new mongoose.Types.ObjectId();
    const variantId = new mongoose.Types.ObjectId();
    const itemId = new mongoose.Types.ObjectId();
    const otherId = new mongoose.Types.ObjectId();
    const cashierId = new mongoose.Types.ObjectId();
    const counter = { username: 'staff-' + nonce, password: randomBytes(16).toString('hex') };
    await cloudDbClient.collection('User').insertOne({ _id: cashierId, name: 'Thu ngân', counterUsername: counter.username,
      managedByTenantId: ownedId, passwordHash: await hash(counter.password) });
    await cloudDbClient.collection('Membership').insertOne({ tenantId: ownedId, userId: cashierId, role: 'CASHIER',
      branchIds: [branchId], counterBranchId: branchId });
    await cloudDbClient.collection('Tenant').insertOne({ _id: otherId, name: 'Cửa hàng quản lý hộ' });
    await cloudDbClient.collection('Membership').insertOne({ userId: ownerId, tenantId: otherId, role: 'MANAGER' });
    await cloudDbClient.collection('products').insertMany([
      { _id: productId, tenantId: ownedId, retailBranchId: branchId, warehouseItemId: itemId, status: 'ACTIVE', productType: 'RETAIL',
        name: 'Hàng của chủ cửa hàng', imageFile: { bytes: Buffer.from('test image') } },
      { tenantId: otherId, name: 'Hàng doanh nghiệp khác' },
    ]);
    await cloudDbClient.collection('productvariants').insertOne({ _id: variantId, tenantId: ownedId, productId,
      sku: 'SYNC-TEST', basePrice: 15000, costPrice: 9000 });
    await cloudDbClient.collection('warehouseitems').insertOne({ _id: itemId, tenantId: ownedId, branchId, name: 'Hàng thử', code: 'SYNC-TEST',
      unit: 'cái', onHand: 10000, minimum: 0, revision: 0, lots: [{ quantity: 10000 }] });
    await cloudDbClient.collection('businessaisettings').insertOne({ _id: ownedId, encryptedKey: 'excluded-test-value' });

    const androidScope = { tenantId: String(ownedId), branchId: String(branchId) };
    assert.equal((await request(cloud, '/desktop-cloud/sync/catalog', 'POST', androidScope)).status, 401);
    const androidGrant = await expectStatus(await request(cloud, '/desktop-cloud/sync/grant', 'POST', undefined,
      cloudIdentity.accessToken), 200);
    const androidBranches = await expectStatus(await request(cloud, '/desktop-cloud/sync/branches', 'POST', undefined,
      androidGrant.token), 200);
    assert.deepEqual(androidBranches.branches, [{ ...androidScope, store: 'Cửa hàng chỉ có trên web', branch: 'Chi nhánh web' }]);
    const androidCatalog = await expectStatus(await request(cloud, '/desktop-cloud/sync/catalog', 'POST', androidScope, androidGrant.token), 200);
    assert.equal(androidCatalog.items.length, 1);
    assert.equal(androidCatalog.items[0].price, 15000);
    assert.equal(androidCatalog.items[0].stockId, String(itemId));
    assert.deepEqual(androidCatalog.stock[0].lots, [{ quantity: 10000 }]);
    assert.equal((await request(cloud, '/desktop-cloud/sync/catalog', 'POST',
      { ...androidScope, tenantId: String(otherId) }, androidGrant.token)).status, 403);
    await expectStatus(await request(cloud, '/desktop-cloud/sync/revoke', 'POST', undefined, androidGrant.token), 200);

    const cloudPost = (path: string, body: unknown) => request(cloud, path, 'POST', body, cloudIdentity.accessToken,
      undefined, { 'Idempotency-Key': randomUUID() }).then(response => expectStatus(response, 201));
    const restaurant = await cloudPost(`/tenants/${ownedId}/branches`, { name: 'Nhà hàng đồng bộ', mode: 'RESTAURANT',
      location: { latitude: 10.77, longitude: 106.69, radiusMeters: 100 } });
    const restaurantRoot = `/tenants/${ownedId}/branches/${restaurant.id}`;
    const table = await cloudPost(`${restaurantRoot}/tables`, { name: 'Bàn đồng bộ' });
    const ingredient = await cloudPost(`${restaurantRoot}/warehouse/items`, { name: 'Gạo kiểm tra', code: 'GAO-DOI-SOAT', unit: 'kg', minimum: '0' });
    await cloudPost(`${restaurantRoot}/warehouse/movements`, { itemId: ingredient.id, revision: ingredient.revision,
      operation: 'RECEIPT', quantity: '10', note: 'Tồn kho mở đầu' });
    const dish = await cloudPost(`${restaurantRoot}/products`, { name: 'Cơm kiểm tra', productType: 'FOOD', variants: [{ basePrice: 30000 }],
      ingredients: [{ itemId: ingredient.id, quantity: '0.2' }] });

    downloadServer = launch(downloadDb, download, downloadPort, true, downloadControlDb);
    await ready(download);
    assert.equal((await request(download, '/auth/login', 'POST', counter)).status, 403);
    const downloadLogin = await expectStatus(await request(download, '/auth/login', 'POST', credentials), 201);
    const checked = { backup: null, web: { stores: 1, branches: 2 } };
    assert.deepEqual(await expectStatus(await request(download, '/desktop-backups/check', 'POST', { password }, downloadLogin.accessToken), 200), checked);
    assert.deepEqual(await expectStatus(await request(download, '/desktop-backups/setup', 'GET', undefined, downloadLogin.accessToken), 200),
      { state: 'web', stores: 1, branches: 2 });
    assert.deepEqual(await expectStatus(await request(download, '/desktop-backups/setup/restore', 'POST', undefined, downloadLogin.accessToken), 200),
      { restartRequired: true });
    const downloaded = await client.db(downloadControlDb).collection('Datastore').findOne({ _id: 'workspace' });
    downloadStaged = downloaded?.pending.database;
    assert.match(downloadStaged!, /^juee_desktop_r_[a-f0-9]{24}$/);
    const downloadedDb = client.db(downloadStaged);
    assert.deepEqual(await downloadedDb.collection('Tenant').distinct('name'), ['Cửa hàng chỉ có trên web']);
    assert.deepEqual((await downloadedDb.collection('products').distinct('name')).sort(), ['Cơm kiểm tra', 'Hàng của chủ cửa hàng']);
    const webImage = await downloadedDb.collection('products', { promoteBuffers: true }).findOne({ tenantId: ownedId });
    assert.equal(webImage?.imageFile.bytes.toString(), 'test image');
    assert.equal(await downloadedDb.collection('User').countDocuments(), 2);
    const roster = await downloadedDb.collection('User').findOne({ _id: cashierId });
    assert.equal(roster?.counterUsername, counter.username);
    assert.equal(roster?.passwordHash, undefined);
    assert.equal((await downloadedDb.collection('User').findOne({ _id: ownerId }))?.passwordHash, undefined);
    assert.equal(await downloadedDb.collection('businessaisettings').countDocuments(), 0);
    assert.equal(await downloadedDb.collection('Session').countDocuments(), 0);
    assert.equal(await cloudDbClient.collection('DesktopCloudBackup').countDocuments(), 0);
    assert.equal(await client.db(downloadDb).collection('Tenant').countDocuments(), 0);
    await stop(downloadServer);
    await client.db(downloadControlDb).collection('Datastore').updateOne({ _id: 'workspace' },
      { $set: { active: downloadStaged }, $unset: { pending: '' } });
    downloadServer = launch(downloadStaged!, download, downloadPort, true, downloadControlDb);
    await ready(download);
    const imported = await expectStatus(await request(download, '/auth/login', 'POST', credentials), 201);
    const cashier = await expectStatus(await request(download, '/auth/login', 'POST', counter), 201);
    const employee = await expectStatus(await request(download, '/auth/me', 'GET', undefined, cashier.accessToken), 200);
    assert.equal(employee.counterOnly, true);
    assert.deepEqual(employee.staffMode, androidScope);
    assert.equal((await request(download, '/desktop-backups/status', 'GET', undefined, cashier.accessToken)).status, 403);
    const importedStores = await expectStatus(await request(download, '/tenants', 'GET', undefined, imported.accessToken), 200);
    assert.deepEqual(importedStores.map((entry: { tenant: { name: string } }) => entry.tenant.name), ['Cửa hàng chỉ có trên web']);
    assert.deepEqual(await expectStatus(await request(local, '/desktop-backups/check', 'POST', { password }, token), 200), checked);

    await expectStatus(await request(download, '/desktop-backups/sync', 'POST', { enabled: true, password }, imported.accessToken), 200);
    await stop(cloudServer);
    const checkoutPath = '/tenants/' + ownedId + '/branches/' + branchId + '/checkout';
    const retailRoot = checkoutPath.slice(0, -'/checkout'.length);
    const localPost = (path: string, body: unknown) => request(download, path, 'POST', body, imported.accessToken,
      undefined, { 'Idempotency-Key': randomUUID() }).then(response => expectStatus(response, 201));
    const localGet = (path: string) => request(download, path, 'GET', undefined, imported.accessToken).then(response => expectStatus(response, 200));
    const register = await localPost(`${retailRoot}/registers`, { name: 'Quầy thử' });
    const shift = await localPost(`${retailRoot}/shifts`, { registerId: register.id, openingCash: 100000 });
    const salePayload = { items: [{ variantId: String(variantId), quantity: 2 }], method: 'CASH', expectedTotal: 30000 };
    const requestHeaders = { 'Idempotency-Key': 'desktop-sync-checkout-test' };
    const offlineSale = await expectStatus(await request(download, checkoutPath, 'POST', salePayload,
      imported.accessToken, undefined, requestHeaders), 201);
    const repeated = await expectStatus(await request(download, checkoutPath, 'POST', salePayload,
      imported.accessToken, undefined, requestHeaders), 201);
    assert.equal(repeated.payment.id, offlineSale.payment.id);
    assert.equal(offlineSale.payment.shiftId, shift.id);
    await localPost(`${retailRoot}/shifts/${shift.id}/cash`, { direction: 'OUT', amount: 5000, note: 'Chi tiền mặt thử' });
    const totals = await localGet(`${retailRoot}/shifts/${shift.id}/summary`);
    assert.deepEqual(totals, { cashSales: 30000, cashRefunds: 0, cashIn: 0, cashOut: 5000, transfers: 0, expectedCash: 125000 });
    const closing = await localPost(`${retailRoot}/shifts/${shift.id}/close`, { closingCash: 123000 });
    assert.equal(closing.cashDifference, -2000);
    assert.equal((await localGet(`${retailRoot}/daily-tasks`)).shift, 1);
    assert.equal((await localPost(`${retailRoot}/shifts/${shift.id}/confirm`, { note: 'Đã kiểm tra số tiền đã đếm' })).confirmedBy, String(ownerId));
    assert.equal((await localGet(`${retailRoot}/daily-tasks`)).shift, 0);
    assert.equal((await downloadedDb.collection('warehouseitems').findOne({ _id: itemId }))?.onHand, 8000);
    assert.equal(await cloudDbClient.collection('payments').countDocuments(), 0);
    await until(async () => (await expectStatus(await request(download, '/desktop-backups/sync', 'GET', undefined, imported.accessToken), 200))
      .waiting === 1, 'Offline checkout is not queued');

    const items = [{ variantId: dish.variants[0].id, quantity: 2 }];
    const tableSession = await localPost(`${restaurantRoot}/table-sessions`, { tableId: table.id });
    await localPost(`${restaurantRoot}/orders`, { tableId: table.id, tableSessionId: tableSession.id, items });
    await localPost(`${restaurantRoot}/table-sessions/${tableSession.id}/serve-all`, undefined);
    const cart = await localGet(`${restaurantRoot}/table-sessions/${tableSession.id}/cart`);
    const tableBill = await localPost(`${restaurantRoot}/table-sessions/${tableSession.id}/checkout`, { revision: cart.revision });
    await localPost(`${restaurantRoot}/bills/${tableBill.id}/payments`, { method: 'CASH', amount: 60000, tableSessionId: tableSession.id });
    const takeaway = await localPost(`${restaurantRoot}/orders`, { items, takeaway: true });
    await localPost(`${restaurantRoot}/takeaway/serve-all`, { orderId: takeaway.id });
    const takeawayBill = await localPost(`${restaurantRoot}/bills`, { orderIds: [takeaway.id] });
    await localPost(`${restaurantRoot}/bills/${takeawayBill.id}/payments`, { method: 'CASH', amount: 60000 });
    const queuePath = `/desktop-backups/sync/${ownedId}/${restaurant.id}?channel=restaurant`;
    assert.equal((await localGet(queuePath)).waiting, 2);
    await stop(downloadServer);
    downloadServer = launch(downloadStaged!, download, downloadPort, true, downloadControlDb);
    await ready(download);
    assert.equal((await localGet(queuePath)).waiting, 2);

    cloudServer = launch(cloudDb, cloud, cloudPort);
    await ready(cloud);
    const webSale = await expectStatus(await request(cloud, checkoutPath, 'POST',
      { items: [{ variantId: String(variantId), quantity: 3 }], method: 'CASH', expectedTotal: 45000 },
      cloudIdentity.accessToken, undefined, { 'Idempotency-Key': 'web-sync-checkout-test' }), 201);
    await until(async () => await cloudDbClient.collection('payments').countDocuments() === 4 &&
      await downloadedDb.collection('payments').countDocuments() === 4, 'Two-way settlement sync did not finish').catch(async cause => {
      const current = await expectStatus(await request(download, '/desktop-backups/sync', 'GET', undefined, imported.accessToken), 200);
      throw new Error(JSON.stringify({ state: current, cloudPayments: await cloudDbClient.collection('payments').countDocuments(),
        desktopPayments: await downloadedDb.collection('payments').countDocuments(),
        cloudJournal: await cloudDbClient.collection('DesktopRetailSales').countDocuments() }), { cause });
    });
    const uploadedPayment = await cloudDbClient.collection('payments').findOne({ _id: new mongoose.Types.ObjectId(offlineSale.payment.id) });
    assert.equal(uploadedPayment?.amount, 30000);
    assert.equal(uploadedPayment?.paidAt.toISOString(), offlineSale.payment.paidAt);
    assert.ok(await downloadedDb.collection('payments').findOne({ _id: new mongoose.Types.ObjectId(webSale.payment.id) }));
    for (const db of [downloadedDb, cloudDbClient]) {
      assert.equal((await db.collection('warehouseitems').findOne({ _id: itemId }))?.onHand, 5000);
      assert.equal(await db.collection('warehousemovements').countDocuments({ itemId }), 2);
      assert.equal((await db.collection('warehouseitems').findOne({ _id: new mongoose.Types.ObjectId(ingredient.id) }))?.onHand, 9200);
    }
    await until(async () => (await localGet(queuePath)).waiting === 0, 'Paid restaurant orders are still waiting');
    const restaurantCursor = { _id: `restaurant/${ownedId}/${restaurant.id}` };
    await downloadedDb.collection('DesktopRetailCursor').updateOne(restaurantCursor, { $set: { pushed: 0 } });
    await until(async () => (await localGet(queuePath)).waiting === 0, 'Paid restaurant orders did not retry after a lost acknowledgement');
    assert.equal(await cloudDbClient.collection('payments').countDocuments({ branchId: new mongoose.Types.ObjectId(restaurant.id) }), 2);
    assert.equal((await cloudDbClient.collection('warehouseitems').findOne({ _id: new mongoose.Types.ObjectId(ingredient.id) }))?.onHand, 9200);
    const independentProduct = new mongoose.Types.ObjectId();
    const independentVariant = new mongoose.Types.ObjectId();
    const independentStock = new mongoose.Types.ObjectId();
    for (const db of [downloadedDb, cloudDbClient]) {
      await db.collection('products').insertOne({ _id: independentProduct, tenantId: ownedId, retailBranchId: branchId,
        productType: 'RETAIL', status: 'ACTIVE', name: 'Hàng đồng bộ độc lập', warehouseItemId: independentStock });
      await db.collection('productvariants').insertOne({ _id: independentVariant, tenantId: ownedId, productId: independentProduct,
        sku: 'SYNC-INDEPENDENT', basePrice: 10000, costPrice: 5000 });
      await db.collection('warehouseitems').insertOne({ _id: independentStock, tenantId: ownedId, branchId, name: 'Hàng đồng bộ độc lập',
        code: 'SYNC-INDEPENDENT', unit: 'cái', onHand: 10000, minimum: 0, revision: 0, lots: [{ quantity: 10000 }] });
    }
    await stop(cloudServer);
    const disputedStock = cloudDbClient.collection('warehouseitems');
    await disputedStock.updateOne({ _id: itemId }, { $set: { onHand: 0, lots: [] } });
    const smallSale = { items: [{ variantId: String(variantId), quantity: 1 }], method: 'CASH', expectedTotal: 15000 };
    const firstHeld = await localPost(checkoutPath, smallSale);
    const secondHeld = await localPost(checkoutPath, smallSale);
    const independentSale = { items: [{ variantId: String(independentVariant), quantity: 1 }], method: 'CASH', expectedTotal: 10000 };
    const independentLocal = await expectStatus(await request(download, checkoutPath, 'POST', independentSale,
      cashier.accessToken, undefined, { 'Idempotency-Key': randomUUID() }), 201);
    cloudServer = launch(cloudDb, cloud, cloudPort);
    await ready(cloud);
    const retailQueuePath = `/desktop-backups/sync/${ownedId}/${branchId}`;
    const paymentId = (sale: { payment: { id: string } }) => new mongoose.Types.ObjectId(sale.payment.id);
    await until(async () => (await localGet(retailQueuePath)).held === 2 &&
      !!await cloudDbClient.collection('payments').findOne({ _id: paymentId(independentLocal) }), 'An unrelated sale was blocked by a stock conflict');
    const queue = await localGet(retailQueuePath);
    assert.equal(queue.waiting, 2);
    assert.match(queue.entries[0].detail, /Kho không đủ/);
    assert.match(queue.entries[1].detail, /Đơn dùng chung hàng/);
    assert.equal(await cloudDbClient.collection('payments').countDocuments({ _id: { $in: [paymentId(firstHeld), paymentId(secondHeld)] } }), 0);
    const independentWeb = await cloudPost(checkoutPath, independentSale);
    await until(async () => !!await downloadedDb.collection('payments').findOne({ _id: paymentId(independentWeb) }),
      'An incoming receipt was blocked by an outgoing conflict');
    await stop(downloadServer);
    downloadServer = launch(downloadStaged!, download, downloadPort, true, downloadControlDb);
    await ready(download);
    assert.equal((await localGet(retailQueuePath)).held, 2);
    await disputedStock.updateOne({ _id: itemId }, { $set: { onHand: 5000, lots: [{ quantity: 5000 }] } });
    await expectStatus(await request(download, retailQueuePath + '/retry', 'POST', undefined, imported.accessToken), 200);
    await until(async () => (await localGet(retailQueuePath)).waiting === 0, 'Reconciled receipts did not leave the held queue');
    assert.equal(await cloudDbClient.collection('payments').countDocuments({ _id: { $in: [paymentId(firstHeld), paymentId(secondHeld)] } }), 2);
    assert.equal((await disputedStock.findOne({ _id: itemId }))?.onHand, 3000);
    assert.equal((await disputedStock.findOne({ _id: independentStock }))?.onHand, 8000);
    assert.equal((await downloadedDb.collection('warehouseitems').findOne({ _id: independentStock }))?.onHand, 8000);
    const saved = await expectStatus(await request(local, '/desktop-backups/backup', 'POST', { password }, token), 200);
    assert.ok(saved.size > 0);
    const backupCollection = client.db(cloudDb).collection('DesktopCloudBackup');
    assert.equal(await backupCollection.countDocuments({ _id: registered.id }), 1);
    assert.deepEqual(await expectStatus(await request(local, '/desktop-backups/check', 'POST', { password }, token), 200),
      { backup: saved, web: checked.web });
    const sourceLogin = await expectStatus(await request(local, '/auth/login', 'POST', credentials), 201);
    assert.deepEqual(await expectStatus(await request(local, '/desktop-backups/setup', 'GET', undefined, sourceLogin.accessToken), 200), { state: 'none' });

    freshServer = launch(freshDb, fresh, freshPort, true, freshControlDb);
    await ready(fresh);
    const freshLogin = () => request(fresh, '/auth/login', 'POST', credentials).then(result => expectStatus(result, 201));
    const firstLogin = await freshLogin();
    assert.equal((await request(fresh, '/desktop-backups/setup/restore', 'POST', undefined, firstLogin.accessToken)).status, 409);
    const detected = await expectStatus(await request(fresh, '/desktop-backups/setup', 'GET', undefined, firstLogin.accessToken), 200);
    assert.deepEqual(detected, { state: 'available', bytes: saved.size });
    assert.equal(await client.db(freshDb).collection('Tenant').countDocuments(), 0);
    assert.equal(await client.db(freshControlDb).collection('Datastore').countDocuments(), 0);
    assert.equal((await request(fresh, '/desktop-backups/setup/skip', 'POST', undefined, firstLogin.accessToken)).status, 200);
    assert.deepEqual(await expectStatus(await request(fresh, '/desktop-backups/setup', 'GET', undefined, firstLogin.accessToken), 200), { state: 'none' });
    assert.equal((await request(fresh, '/desktop-backups/setup/restore', 'POST', undefined, firstLogin.accessToken)).status, 409);

    const secondLogin = await freshLogin();
    assert.deepEqual(await expectStatus(await request(fresh, '/desktop-backups/setup', 'GET', undefined, secondLogin.accessToken), 200), detected);
    assert.deepEqual(await expectStatus(await request(fresh, '/desktop-backups/setup/restore', 'POST', undefined, secondLogin.accessToken), 200),
      { restartRequired: true });
    const freshPending = await client.db(freshControlDb).collection('Datastore').findOne({ _id: 'workspace' });
    freshStaged = freshPending?.pending.database;
    assert.match(freshStaged!, /^juee_desktop_r_[a-f0-9]{24}$/);
    assert.equal((await client.db(freshStaged).collection('Tenant').findOne())?.name, 'Trước khi sao lưu');
    assert.equal(await client.db(freshDb).collection('Tenant').countDocuments(), 0);
    assert.deepEqual(await expectStatus(await request(fresh, '/desktop-backups/setup', 'GET', undefined, secondLogin.accessToken), 200), { state: 'restart' });

    const other = { ...identity, phone: '0901234586', citizenId: '000000000086' };
    assert.equal((await request(cloud, '/auth/register', 'POST', other)).status, 201);
    assert.equal((await request(local, '/auth/login', 'POST', { phone: other.phone, password })).status, 409);
    const remote = await expectStatus(await request(cloud, '/auth/login', 'POST', { phone: other.phone, password }), 201);
    assert.equal((await request(cloud, '/desktop-cloud/backup', 'GET', undefined, remote.accessToken)).status, 404);

    const signedInCloud = await expectStatus(await request(cloud, '/auth/login', 'POST', credentials), 201);
    const grant = await expectStatus(await request(cloud, '/desktop-cloud/automatic/grant', 'POST', undefined, signedInCloud.accessToken), 200);
    assert.equal((await request(cloud, '/desktop-cloud/backup', 'GET', undefined, grant.token)).status, 401);
    assert.equal((await request(cloud, '/auth/me', 'GET', undefined, grant.token)).status, 401);
    assert.equal((await request(local, '/desktop-backups/automatic', 'POST', { enabled: true, password }, token)).status, 200);
    assert.equal((await request(cloud, '/desktop-cloud/manifest', 'GET', undefined, grant.token)).status, 401);
    await until(async () => (await backupCollection.findOne({ _id: registered.id }))?.sha256 !== saved.sha256, 'Initial automatic backup was not saved');
    assert.equal(await client.db(cloudDb).collection('DesktopCloudArchive.files').countDocuments(), 1);
    const control = client.db(controlDb).collection('Datastore');
    const settings = await control.findOne({ _id: 'workspace' });
    assert.equal(settings?.automatic?.secret.includes('juee_backup_'), false);

    await stop(cloudServer);
    const photo = randomBytes(9 * 1024 * 1024);
    const fileId = (await client.db(desktopDb).collection('backup_test_photos').insertOne({ bytes: photo })).insertedId;
    assert.equal((await request(local, '/tenants/' + business.id, 'PATCH', { name: 'Đã lưu khi mất mạng' }, token)).status, 200);
    await until(async () => (await control.findOne({ _id: 'workspace' }))?.automatic?.lastError === 'connection', 'No retry state while offline');
    assert.equal((await backupCollection.findOne({ _id: registered.id }))?.sha256, settings?.lastBackup.sha256);
    cloudServer = launch(cloudDb, cloud, cloudPort);
    await ready(cloud);
    await until(async () => (await backupCollection.findOne({ _id: registered.id }))?.size > 8 * 1024 * 1024, 'Large backup after reconnect did not arrive');
    await until(async () => !(await control.findOne({ _id: 'workspace' }))?.automatic?.lastError, 'Automatic backup did not clear the connection error');
    // The manifest is committed before the archive files are closed. Wait for the same
    // ready state as the settings screen before asking to disable automatic backup.
    await until(async () => {
      const status = await expectStatus(await request(local, '/desktop-backups/status', 'GET', undefined, token), 200);
      return status.automatic && status.savedAt && !status.running && !status.automaticError;
    }, 'Automatic backup did not release the archive lock');
    assert.deepEqual(await expectStatus(await request(local, '/desktop-backups/automatic', 'POST', { enabled: false }, token), 200), { enabled: false });
    assert.equal(await client.db(cloudDb).collection('DesktopCloudGrant').countDocuments(), 0);

    assert.equal((await request(local, '/tenants/' + business.id, 'PATCH', { name: 'Giao dịch sau sao lưu' }, token)).status, 200);
    const restore = await expectStatus(await request(local, '/desktop-backups/restore', 'POST', { password }, token), 200);
    assert.deepEqual(restore, { restartRequired: true });
    const pending = await client.db(controlDb).collection('Datastore').findOne({ _id: 'workspace' });
    assert.equal(pending?.pending.from, desktopDb);
    staged = pending?.pending.database;
    assert.match(staged!, /^juee_desktop_r_[a-f0-9]{24}$/);
    assert.equal((await client.db(staged).collection('Tenant').findOne())?.name, 'Đã lưu khi mất mạng');
    const restoredPhoto = await client.db(staged).collection('backup_test_photos', { promoteBuffers: true }).findOne({ _id: fileId });
    assert.ok(photo.equals(restoredPhoto?.bytes));
    assert.equal((await client.db(desktopDb).collection('Tenant').findOne())?.name, 'Giao dịch sau sao lưu');
    assert.equal((await client.db(staged).collection('User').findOne())?.passwordHash, undefined);
    assert.equal(await client.db(staged).collection('Session').countDocuments(), 0);

    await stop(cloudServer);
    assert.equal((await request(local, '/auth/login', 'POST', credentials)).status, 503);
    const refreshed = await expectStatus(await request(local, '/auth/refresh', 'POST', undefined, undefined, refreshCookie), 201);
    const localStores = await expectStatus(await request(local, '/tenants', 'GET', undefined, refreshed.accessToken), 200);
    assert.equal(localStores[0].tenant.name, 'Giao dịch sau sao lưu');
  } finally {
    await Promise.all([stop(cloudServer), stop(desktopServer), stop(freshServer), stop(downloadServer)]);
    for (const db of [cloudDb, desktopDb, controlDb, freshDb, freshControlDb, downloadDb, downloadControlDb, staged, freshStaged, downloadStaged]) {
      if (db) await client.db(db).dropDatabase();
    }
    await client.close();
  }
});
