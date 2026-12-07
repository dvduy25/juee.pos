import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { connectDatabase } from '../src/config/db';
import { AuditLog, Bill, BookingRequest, Branch, BranchProductStock, DiningTable, DishRecipe, GuestSession, HotelBooking, HotelPackage, IdempotencyRecord, IncomingTransfer, IngredientShortage, KitchenTicket,
  MemberPayment, Membership, Order, OutboxEvent, Payment, PaymentIntent, Product, ProductVariant, PurchaseReceipt, Refund, Subscription, TableSession, Tenant, TicketSale,
  TicketType, UnavailableProduct, User, UserSession, VnpayMerchant, WarehouseItem, WarehouseMovement } from '../src/models';
import { facilityToday, shiftDays } from '../src/services/membership-plans';
import { validVnpaySignature, vnpaySignature } from '../src/services/vnpay-protocol';

test('service branches sell warehouse goods from reception and account for them separately', { timeout: 90000 }, async () => {
  const rawUri = process.env.TEST_DATABASE_URL;
  assert.ok(rawUri, 'Set TEST_DATABASE_URL to an isolated MongoDB replica set.');
  const uri = new URL(rawUri);
  assert.match(uri.pathname, /^\/[a-z0-9_-]+_test$/i);
  uri.pathname = uri.pathname.replace(/_test$/i, '_counter_test');
  const port = process.env.COUNTER_TEST_API_PORT ?? String(Number(process.env.TEST_API_PORT ?? 14000) + 2);
  const origin = 'http://localhost:3000';
  const env = { ...process.env, NODE_ENV: 'test', PORT: port, BIND_HOST: '127.0.0.1', WEB_ORIGIN: origin, PUBLIC_ORDER_ORIGIN: '',
    VNPAY_API_ORIGIN: 'https://api.example.com', VNPAY_KEY_ENCRYPTION_SECRET: randomBytes(32).toString('hex'),
    MONGODB_URI: uri.href, JWT_SECRET: randomBytes(32).toString('hex'), SMTP_URL: '', MAIL_FROM: '', BOOTSTRAP_ADMIN_EMAIL: '' };
  process.env.MONGODB_URI = uri.href;
  const seeded = spawnSync(process.execPath, ['--import', 'tsx', 'src/jobs/seed.ts'], { env, encoding: 'utf8', timeout: 15000 });
  assert.equal(seeded.status, 0, seeded.stderr);
  await connectDatabase();
  const legacySite = await Tenant.create({ name: 'Tiệm Trà Đá' });
  const legacyBranch = await Branch.create({ tenantId: legacySite._id, name: 'Quận 1', mode: 'CAFE', onlineBookingEnabled: true });
  const server = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { env, stdio: 'ignore' });
  const exited = once(server, 'exit');

  const userIds: string[] = [];
  const tenantIds: string[] = [legacySite.id];
  let requestCount = 0;
  let firstRequestAt = Date.now();
  let nextWindow: Promise<void> | undefined;
  const request = async (route: string, method = 'GET', body?: unknown, token?: string, key = randomUUID()) => {
    // Keep this scenario below the regular per-minute API limit.
    if (requestCount >= 298) {
      nextWindow ??= setTimeout(Math.max(0, firstRequestAt + 63_000 - Date.now())).then(() => {
        firstRequestAt = Date.now();
        requestCount = 0;
        nextWindow = undefined;
      });
      await nextWindow;
    }
    requestCount++;
    return fetch(`http://127.0.0.1:${port}/api/v1${route}`, {
      method, body: body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000),
      headers: { Origin: origin, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        'Idempotency-Key': key, ...(token && { Authorization: token.startsWith('Guest ') ? token : `Bearer ${token}` }) },
    });
  };
  const expectJson = async (response: Response, status = 201) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  try {
    let healthy = false;
    for (let attempt = 0; attempt < 25 && !healthy; attempt++) {
      healthy = (await request('/health').catch(() => undefined))?.ok ?? false;
      if (!healthy) await setTimeout(200);
    }
    assert.ok(healthy);
    assert.deepEqual(await expectJson(await request('/bookings/tiem-tra-da/quan-1'), 200),
      { storeName: legacySite.name, branchName: legacyBranch.name, mode: 'CAFE' });
    const today = facilityToday();
    const [expired, nearest, preferred, latest] = [-2, 3, 10, 20].map(days => shiftDays(today, days));
    {
      const credentials = { phone: '0901234539', password: 'counter-test-password-1' };
      const user = await expectJson(await request('/auth/register', 'POST',
        { ...credentials, name: 'Chủ nhà hàng', citizenId: '000000000039', issuedOn: '2024-05-01' }));
      userIds.push(user.id);
      const { accessToken: owner } = await expectJson(await request('/auth/login', 'POST', credentials));
      const location = { latitude: 21, longitude: 105, radiusMeters: 100 };
      const site = await expectJson(await request('/tenants', 'POST', { name: 'Nhà hàng thử nghiệm',
        branch: { name: 'Nhà hàng', mode: 'RESTAURANT', location } }, owner));
      tenantIds.push(site.id);
      const root = `/tenants/${site.id}/branches/${site.branches[0].id}`;
      const flour = await expectJson(await request(`${root}/warehouse/items`, 'POST',
        { name: 'Bột gạo', code: 'BOT', unit: 'kg', minimum: '0' }, owner));
      async function purchase(lines: { quantity: string; expiresOn: string }[]) {
        await expectJson(await request(`${root}/purchases`, 'POST', { supplier: 'Kho nguyên liệu', method: 'CASH',
          lines: lines.map(line => ({ ...line, itemId: flour.id, unitCost: 20000, taxBps: 0 })) }, owner));
      }
      const stock = async () => expectJson(await request(`${root}/warehouse/items/${flour.id}`, 'GET', undefined, owner), 200);
      await purchase([{ quantity: '1', expiresOn: expired }, { quantity: '0.1', expiresOn: nearest }]);
      const dish = await expectJson(await request(`${root}/products`, 'POST', { name: 'Bánh cuốn', productType: 'FOOD', variants: [{ basePrice: 35000 }],
        ingredients: [{ itemId: flour.id, quantity: '0.4' }] }, owner));
      const items = [{ variantId: dish.variants[0].id, quantity: 1 }];
      const { id: tableId } = await expectJson(await request(`${root}/tables`, 'POST', { name: 'Bàn 1' }, owner));
      const qr = await expectJson(await request(`${root}/tables/${tableId}/qr`, 'GET', undefined, owner), 200);
      const tableToken = new URL(qr.url).pathname.split('/').pop();
      const { id: tableSessionId } = await expectJson(await request(`${root}/table-sessions`, 'POST', { tableId }, owner));
      const position = () => ({ latitude: location.latitude, longitude: location.longitude, accuracy: 8, measuredAt: Date.now() });
      const { token } = await expectJson(await request(`/guest/sessions/${site.id}/${tableToken}`, 'POST', { name: 'Khách thử', position: position() }));
      const guest = `Guest ${token}`;
      const menuPath = `/guest/menu/${site.id}/${tableToken}`;
      const [menuDish] = (await expectJson(await request(menuPath), 200)).products;
      assert.equal(menuDish.recipeStatus, 'LOW');
      assert.equal(menuDish.variants[0].paused, undefined);
      const posInput = { items, productType: 'FOOD', tableId, tableSessionId };
      const posOrder = await expectJson(await request(`${root}/orders`, 'POST', posInput, owner));
      const guestKey = randomUUID();
      const guestOrder = await expectJson(await request('/guest/orders', 'POST', { items, position: position() }, guest, guestKey));
      assert.deepEqual(await expectJson(await request('/guest/orders', 'POST', { items, position: position() }, guest, guestKey)), guestOrder);
      const soldStock = await stock();
      assert.equal(soldStock.onHand, 1000);
      assert.equal(soldStock.ingredientShortage, 700);
      const oldestAllocation = soldStock.lots.find((lot: { expiresOn: string }) => lot.expiresOn === nearest);
      assert.equal(oldestAllocation.quantity, 0);
      const pause = `${root}/products/${dish.id}/availability`;
      await expectJson(await request(pause, 'PATCH', { paused: true }, owner), 200);
      assert.equal((await expectJson(await request(menuPath), 200)).products[0].variants[0].paused, true);
      assert.equal((await request(`${root}/orders`, 'POST', posInput, owner)).status, 409);
      assert.equal((await request('/guest/orders', 'POST', { items, position: position() }, guest)).status, 409);
      await expectJson(await request(pause, 'PATCH', { paused: false }, owner), 200);

      const deduction = `${root}/products/${dish.id}/stock-deduction`;
      await expectJson(await request(deduction, 'PATCH', { deductStock: false }, owner), 200);
      const manualDish = (await expectJson(await request(menuPath), 200)).products[0];
      assert.equal(manualDish.recipeStatus, undefined);
      assert.equal(manualDish.variants[0].paused, undefined);
      const manualItems = [{ variantId: dish.variants[0].id, quantity: 3 }];
      const manualPos = await expectJson(await request(`${root}/orders`, 'POST', { ...posInput, items: manualItems }, owner));
      const manualGuest = await expectJson(await request('/guest/orders', 'POST', { items: manualItems, position: position() }, guest));
      assert.equal((await stock()).revision, soldStock.revision);
      assert.equal(await IngredientShortage.countDocuments({ tenantId: site.id }), 2);
      await expectJson(await request(pause, 'PATCH', { paused: true }, owner), 200);
      assert.equal((await request('/guest/orders', 'POST', { items, position: position() }, guest)).status, 409);
      await expectJson(await request(pause, 'PATCH', { paused: false }, owner), 200);

      await purchase([{ quantity: '0.2', expiresOn: expired }]);
      const beforeReceipt = await stock();
      assert.equal(beforeReceipt.onHand, 1200);
      assert.equal(beforeReceipt.ingredientShortage, 700);
      await expectJson(await request(`${root}/warehouse/movements`, 'POST', { itemId: flour.id, operation: 'RECEIPT', quantity: '0.2',
        revision: beforeReceipt.revision, note: 'Bù nguyên liệu', expiresOn: preferred }, owner));
      assert.equal((await stock()).ingredientShortage, 500);
      await expectJson(await request(`${root}/orders/${posOrder.id}/cancel`, 'POST', { reason: 'Khách đổi món' }, owner));
      const afterCancel = await stock();
      assert.equal(afterCancel.ingredientShortage, 400);
      assert.equal(afterCancel.onHand, 1500);
      assert.deepEqual(afterCancel.lots, [{ expiresOn: expired, quantity: 1200 }, { expiresOn: nearest, quantity: 100 },
        { expiresOn: preferred, quantity: 200 }]);
      await purchase([{ quantity: '0.55', expiresOn: latest }]);
      const restocked = await stock();
      assert.equal(restocked.onHand, 1650);
      assert.equal(restocked.ingredientShortage, undefined);
      await expectJson(await request(`${root}/orders/${guestOrder.id}/cancel`, 'POST', { reason: 'Khách ngừng gọi món' }, owner));
      const finalStock = await stock();
      assert.equal(finalStock.onHand, 2050);
      assert.equal(finalStock.lots.at(-1).quantity, 550);
      assert.equal(await IngredientShortage.countDocuments({ tenantId: site.id }), 0);

      await expectJson(await request(deduction, 'PATCH', { deductStock: true }, owner), 200);
      await expectJson(await request(`${root}/orders/${manualPos.id}/cancel`, 'POST', { reason: 'Khách đổi món' }, owner));
      await expectJson(await request(`${root}/orders/${manualGuest.id}/cancel`, 'POST', { reason: 'Khách đổi món' }, owner));
      assert.equal((await stock()).revision, finalStock.revision);
      await expectJson(await request(`${root}/orders`, 'POST', posInput, owner));
      assert.equal((await stock()).onHand, finalStock.onHand - 400);

      const newDish = await expectJson(await request(`${root}/products`, 'POST',
        { name: 'Nước lọc', productType: 'FOOD', variants: [{ basePrice: 5000 }], deductStock: false }, owner));
      assert.equal(newDish.deductStock, false);
      const newDeduction = `${root}/products/${newDish.id}/stock-deduction`;
      assert.equal((await request(newDeduction, 'PATCH', { deductStock: true }, owner)).status, 409);
      await expectJson(await request(`${root}/orders`, 'POST',
        { ...posInput, items: [{ variantId: newDish.variants[0].id, quantity: 1 }] }, owner));
      const anotherBranch = await expectJson(await request(`/tenants/${site.id}/branches`, 'POST',
        { name: 'Chi nhánh thứ hai', mode: 'RESTAURANT', location }, owner));
      const anotherCatalog = await expectJson(await request(`/tenants/${site.id}/branches/${anotherBranch.id}/products?productType=FOOD`,
        'GET', undefined, owner), 200);
      const anotherDish = anotherCatalog.find((item: { id: string }) => item.id === newDish.id);
      assert.equal(anotherDish.deductStock, true);
      assert.equal(anotherDish.recipeStatus, 'MISSING');

      const queue = `${root}/booking-requests`;
      await expectJson(await request(`${queue}/settings`, 'PATCH', { enabled: true }, owner), 200);
      const started = new Date(Date.now() + 3600000).toISOString();
      const bookingPath = `/bookings/${site.id}/${site.branches[0].id}`;
      const bookingData = { guestName: 'Khách đặt bàn', phone: '0912345678', startsAt: started, partySize: 3 };
      const bookingAttempts = [bookingData, { ...bookingData, phone: '+84 912 345 678' }]
        .map(data => ({ data, key: randomUUID() }));
      const bookingResults = await Promise.all(bookingAttempts.map(({ data, key }) => request(bookingPath, 'POST', data, undefined, key)));
      assert.deepEqual(bookingResults.map(result => result.status).sort(), [201, 409]);
      const createdIndex = bookingResults.findIndex(result => result.status === 201);
      const booking = await expectJson(bookingResults[createdIndex]);
      assert.equal((await expectJson(bookingResults[1 - createdIndex], 409)).code, 'BOOKING_PHONE_ALREADY_BOOKED');
      const created = bookingAttempts[createdIndex];
      assert.deepEqual(await expectJson(await request(bookingPath, 'POST', created.data, undefined, created.key)), booking);
      assert.equal((await expectJson(await request(`${root}/tables`, 'GET', undefined, owner), 200)).pendingBookings, 1);
      assert.equal((await request(`${queue}/pending`)).status, 401);
      assert.equal((await expectJson(await request(`${queue}/pending`, 'GET', undefined, owner), 200)).count, 1);
      const requests = await expectJson(await request(`${queue}?desk=1&status=PENDING&page=1`, 'GET', undefined, owner), 200);
      assert.ok(requests.enabled && requests.bookingPath.startsWith('/dat-truoc/'));
      assert.equal(requests.items[0].id, booking.id);
      const free = await expectJson(await request(`${root}/tables`, 'POST', { name: 'Bàn đặt trước' }, owner));
      await expectJson(await request(`${queue}/${booking.id}?desk=1`, 'PATCH', { status: 'CONFIRMED', tableId: tableId }, owner), 409);
      await expectJson(await request(`${queue}/${booking.id}?desk=1`, 'PATCH', { status: 'CONFIRMED', tableId: free.id }, owner), 200);
      const duplicate = await expectJson(await request(bookingPath, 'POST', {
        ...bookingData, startsAt: new Date(Date.now() + 7200000).toISOString(),
      }), 409);
      assert.equal(duplicate.code, 'BOOKING_PHONE_ALREADY_BOOKED');
      const board = await expectJson(await request(`${root}/tables`, 'GET', undefined, owner), 200);
      assert.equal(board.pendingBookings, 0);
      assert.deepEqual(board.qrOrdering, { enabled: false, legacy: true, requiresApproval: true });
      assert.equal((await expectJson(await request(`${queue}/pending`, 'GET', undefined, owner), 200)).count, 0);
      assert.equal(board.tables.find((table: { id: string }) => table.id === free.id).reservation.guests, 3);
      const retryData = { ...bookingData, phone: '0912223334' };
      const oldBooking = { ...retryData, tenantId: site.id, branchId: site.branches[0].id, phone: '+84912223334' };
      await BookingRequest.insertMany([
        { ...oldBooking, status: 'DECLINED' },
        { ...oldBooking, startsAt: new Date(Date.now() - 3600000), status: 'CONFIRMED' },
      ]);
      const allowed = await expectJson(await request(bookingPath, 'POST', retryData));
      await expectJson(await request(`${queue}/${allowed.id}?desk=1`, 'PATCH', { status: 'DECLINED' }, owner), 200);
      await expectJson(await request(`${queue}/settings?desk=1`, 'PATCH', { enabled: false, reason: 'FULL' }, owner), 200);
      assert.equal((await expectJson(await request(`/bookings/${site.id}/${site.branches[0].id}`), 404)).message, 'Đã hết bàn');
      const automatic = await expectJson(await request(`${root}/tables`, 'POST', { name: 'Bàn tự gọi món' }, owner));
      const automaticToken = new URL(automatic.qr.url).pathname.split('/').pop();
      const autoMenu = `/guest/menu/${site.id}/${automaticToken}`;
      const autoName = `/guest/name-check/${site.id}/${automaticToken}`;
      const autoLocation = `/guest/location/${site.id}/${automaticToken}`;
      const autoJoin = `/guest/sessions/${site.id}/${automaticToken}`;
      const autoSwitch = `${root}/tables/qr-ordering`;
      const legacyOff = await expectJson(await request(`${root}/tables`, 'POST', { name: 'Bàn QR đã tắt' }, owner));
      await DiningTable.updateOne({ _id: legacyOff.id }, { $set: { qrOrdering: false } });
      const menuFor = (table: { qr: { url: string } }) => new URL(table.qr.url).pathname.replace('/order/', '/guest/menu/');
      const outside = await expectJson(await request(`/tenants/${site.id}/branches/${anotherBranch.id}/tables`, 'POST',
        { name: 'Bàn ở chi nhánh khác' }, owner));
      assert.equal((await expectJson(await request(autoMenu), 200)).orderState, 'WAITING');
      assert.equal((await expectJson(await request(menuFor(legacyOff)), 200)).orderState, 'DISABLED');
      assert.equal((await request(autoSwitch, 'PATCH', { enabled: true })).status, 401);
      await expectJson(await request(autoSwitch, 'PATCH', { enabled: true }, owner), 200);
      const ready = await expectJson(await request(autoMenu), 200);
      assert.equal(ready.orderState, 'READY');
      assert.equal(ready.serviceId, undefined);
      assert.equal((await expectJson(await request(menuFor(legacyOff)), 200)).orderState, 'READY');
      assert.equal((await expectJson(await request(menuFor(free)), 200)).orderState, 'RESERVED');
      assert.equal((await expectJson(await request(menuFor(outside)), 200)).orderState, 'WAITING');
      assert.deepEqual((await expectJson(await request(`${root}/tables`, 'GET', undefined, owner), 200)).qrOrdering,
        { enabled: true, legacy: false, requiresApproval: true });
      const updatedPin = { ...location, latitude: location.latitude + 0.003, radiusMeters: 80 };
      assert.deepEqual((await expectJson(await request(root, 'PATCH', { location: updatedPin }, owner), 200)).location, updatedPin);
      const qrPosition = () => ({ ...position(), latitude: updatedPin.latitude });
      await expectJson(await request(autoLocation, 'POST', { position: position() }), 403);
      await expectJson(await request(autoName, 'POST', { name: 'Khách An', position: position() }), 403);
      await expectJson(await request(autoJoin, 'POST', { name: 'Khách An', position: position() }), 403);
      await expectJson(await request(autoLocation, 'POST', { position: qrPosition() }));
      await expectJson(await request(autoName, 'POST', { name: '   ', position: qrPosition() }), 400);
      await expectJson(await request(autoJoin, 'POST', { position: qrPosition() }), 400);
      assert.deepEqual(await expectJson(await request(autoName, 'POST', { name: 'Khách An', position: qrPosition() })), {});
      assert.equal((await expectJson(await request(autoMenu), 200)).serviceId, undefined);
      const joined = await expectJson(await request(autoJoin, 'POST', { name: 'Khách An', position: qrPosition() }));
      const openBoard = await expectJson(await request(`${root}/tables`, 'GET', undefined, owner), 200);
      assert.equal(openBoard.tables.find((table: { id: string }) => table.id === automatic.id).sessionId, joined.serviceId);
      assert.equal(await Order.countDocuments({ tableSessionId: joined.serviceId }), 0);
      await expectJson(await request('/guest/table-payment/request', 'POST', undefined, `Guest ${joined.token}`), 409);
      const mismatch = await expectJson(await request(autoName, 'POST', { name: 'Khách Bình', position: qrPosition() }), 409);
      assert.equal(mismatch.code, 'TABLE_GUEST_NAME_MISMATCH');
      assert.ok(!JSON.stringify(mismatch).includes('Khách An'));
      await expectJson(await request(autoJoin, 'POST', { name: 'Khách Bình', position: qrPosition() }), 409);
      const joinedAgain = await expectJson(await request(autoJoin, 'POST', { name: '  KHÁCH  AN  ', position: qrPosition() }));
      assert.equal(joinedAgain.serviceId, joined.serviceId);
      const qrItems = [{ variantId: newDish.variants[0].id, quantity: 1 }];
      await expectJson(await request('/guest/orders', 'POST', { items: qrItems, position: position() }, `Guest ${joined.token}`), 403);
      const queued = await expectJson(await request('/guest/orders', 'POST', { items: qrItems, position: qrPosition() }, `Guest ${joinedAgain.token}`));
      assert.equal(queued.status, 'PLACED');
      assert.equal(await KitchenTicket.countDocuments({ orderId: queued.id }), 0);
      const qrBoard = async () => expectJson(await request(`${root}/tables`, 'GET', undefined, owner), 200);
      const activeQrIds = (board: { sessions: { id: string; qrOrderIds?: string[] }[] }) =>
        board.sessions.find(item => item.id === joined.serviceId)?.qrOrderIds?.sort();
      assert.deepEqual(activeQrIds(await qrBoard()), [queued.id]);
      const deskActivity = await expectJson(await request(`${root}/customer-activity`, 'GET', undefined, owner), 200);
      assert.equal(deskActivity.pendingBookings, 0);
      assert.ok(deskActivity.events.some((item: { type: string; resourceId: string }) =>
        item.type === 'booking.created' && item.resourceId === booking.id));
      assert.ok(deskActivity.events.some((item: { type: string; resourceId: string }) =>
        item.type === 'order.qr.created' && item.resourceId === joined.serviceId));
      await expectJson(await request(`${root}/tables/qr-approval`, 'PATCH', { required: false }, owner), 200);
      await expectJson(await request(autoSwitch, 'PATCH', { enabled: false }, owner), 200);
      const disabled = await expectJson(await request(autoMenu), 200);
      assert.equal(disabled.orderState, 'DISABLED');
      assert.deepEqual(disabled.products, []);
      assert.equal((await expectJson(await request(menuFor(legacyOff)), 200)).orderState, 'DISABLED');
      assert.equal((await request(autoJoin, 'POST', { name: 'Khách An', position: qrPosition() })).status, 401);
      assert.equal((await request('/guest/orders', 'POST', { items: qrItems, position: qrPosition() }, `Guest ${joined.token}`)).status, 401);
      const newTable = await expectJson(await request(`${root}/tables`, 'POST', { name: 'Bàn thêm sau khi tắt QR' }, owner));
      assert.equal((await expectJson(await request(menuFor(newTable)), 200)).orderState, 'DISABLED');
      await expectJson(await request(autoSwitch, 'PATCH', { enabled: true }, owner), 200);
      assert.equal((await request('/guest/orders', 'POST', { items: qrItems, position: qrPosition() }, `Guest ${joined.token}`)).status, 401);
      assert.equal((await expectJson(await request(menuFor(newTable)), 200)).orderState, 'READY');
      const rejoined = await expectJson(await request(autoJoin, 'POST', { name: 'khách an', position: qrPosition() }));
      assert.equal(rejoined.serviceId, joined.serviceId);
      const directKey = randomUUID();
      const direct = await expectJson(await request('/guest/orders', 'POST', { items: qrItems, position: qrPosition() }, `Guest ${rejoined.token}`, directKey));
      assert.equal(direct.status, 'ACCEPTED');
      assert.deepEqual(await expectJson(await request('/guest/orders', 'POST', { items: qrItems, position: qrPosition() },
        `Guest ${rejoined.token}`, directKey)), direct);
      assert.equal(await KitchenTicket.countDocuments({ orderId: direct.id }), 1);
      const requestBill = () => request('/guest/table-payment/request', 'POST', undefined, `Guest ${rejoined.token}`);
      const billRequests = await Promise.all([requestBill(), requestBill()]);
      for (const response of billRequests) assert.deepEqual(await expectJson(response), { ok: true });
      const billBoard = await qrBoard();
      assert.deepEqual(activeQrIds(billBoard), [queued.id, direct.id].sort());
      assert.ok(billBoard.sessions.find((item: { id: string }) => item.id === joined.serviceId)?.paymentRequestedAt);
      const billActivity = await expectJson(await request(`${root}/customer-activity?billRequests=1`, 'GET', undefined, owner), 200);
      assert.deepEqual(billActivity.events.filter((item: { type: string }) => item.type === 'table.payment.requested')
        .map((item: { resourceId: string }) => item.resourceId), [joined.serviceId]);
      const anotherRoot = `/tenants/${site.id}/branches/${anotherBranch.id}`;
      const anotherActivity = await expectJson(await request(`${anotherRoot}/customer-activity?billRequests=1`, 'GET', undefined, owner), 200);
      assert.ok(anotherActivity.events.every((item: { type: string }) => item.type !== 'table.payment.requested'));
      const kitchenActivity = await expectJson(await request(`${root}/customer-activity?view=kitchen`, 'GET', undefined, owner), 200);
      assert.deepEqual(kitchenActivity.events.map((item: { type: string; resourceId: string }) => [item.type, item.resourceId]),
        [['order.qr.kitchen', direct.id]]);
      const newJoin = menuFor(newTable).replace('/guest/menu/', '/guest/sessions/');
      const firstVisit = await expectJson(await request(newJoin, 'POST', { name: 'Tên lượt đầu', position: qrPosition() }));
      await expectJson(await request(`${root}/table-sessions/${firstVisit.serviceId}/close`, 'POST', undefined, owner));
      const secondVisit = await expectJson(await request(newJoin, 'POST', { name: 'Tên lượt sau', position: qrPosition() }));
      assert.notEqual(firstVisit.serviceId, secondVisit.serviceId);

      const merchantKey = randomBytes(32).toString('hex');
      const merchant = { code: 'JUEETEST', secret: merchantKey, environment: 'SANDBOX' };
      const merchantPath = `${root}/vnpay`;
      const linked = await expectJson(await request(merchantPath, 'PUT', merchant, owner), 200);
      assert.equal(linked.ipnUrl, 'https://api.example.com/api/v1/vnpay/ipn');
      assert.equal((await request(merchantPath)).status, 401);
      const merchantSettings = await expectJson(await request(merchantPath, 'GET', undefined, owner), 200);
      assert.deepEqual(merchantSettings.merchant, { code: merchant.code, environment: merchant.environment });
      assert.equal(merchantSettings.setupIssues.SANDBOX, null);
      assert.ok(!JSON.stringify(merchantSettings).includes(merchantKey));
      const scope = { tenantId: site.id, branchId: site.branches[0].id };
      const unpaid = await Bill.create({ ...scope, orderIds: [], totalAmount: 125000, paidAmount: 0, status: 'OPEN' });
      const paymentPath = `${root}/bills/${unpaid.id}`;
      const payload = { provider: 'VNPAY', amount: 125000 };
      const intent = await expectJson(await request(`${paymentPath}/payment-intents`, 'POST', payload, owner));
      assert.equal((await expectJson(await request(`${paymentPath}/payment-intents`, 'POST', payload, owner))).id, intent.id);
      assert.equal((await request(`${paymentPath}/payments`, 'POST', { method: 'CASH', amount: payload.amount }, owner)).status, 409);
      assert.equal((await request(`${paymentPath}/payments`, 'POST', { method: 'TRANSFER', intentId: intent.id, bankReference: 'manual' }, owner)).status, 404);
      const localCheckout = new URL(new URL(intent.checkoutUrl).pathname, `http://127.0.0.1:${port}`);
      const redirect = await fetch(localCheckout, { redirect: 'manual' });
      assert.equal(redirect.status, 302);
      const providerUrl = new URL(redirect.headers.get('location')!);
      assert.equal(providerUrl.hostname, 'sandbox.vnpayment.vn');
      assert.equal(providerUrl.searchParams.get('vnp_BankCode'), 'VNPAYQR');
      assert.ok(validVnpaySignature(Object.fromEntries(providerUrl.searchParams), merchantKey));
      const callback = (amount: number, secret: string) => {
        const fields = { vnp_TmnCode: merchant.code, vnp_Amount: String(amount * 100), vnp_TxnRef: intent.reference,
          vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionNo: '202612020001' };
        return new URLSearchParams({ ...fields, vnp_SecureHash: vnpaySignature(fields, secret) });
      };
      const notice = (query: URLSearchParams) => request(`/vnpay/ipn?${query}`).then(response => expectJson(response, 200));
      assert.equal((await notice(callback(payload.amount, 'wrong-secret'))).RspCode, '97');
      assert.equal((await notice(callback(payload.amount + 1, merchantKey))).RspCode, '04');
      assert.equal((await request(`/vnpay/return?${callback(payload.amount, merchantKey)}`)).status, 200);
      assert.equal(await Payment.countDocuments({ ...scope, billId: unpaid.id }), 0);
      const results = await Promise.all([1, 2].map(() => notice(callback(payload.amount, merchantKey))));
      assert.deepEqual(results.map(result => result.RspCode).sort(), ['00', '02']);
      assert.equal((await expectJson(await request(paymentPath, 'GET', undefined, owner), 200)).status, 'PAID');
      assert.equal(await Payment.countDocuments({ ...scope, billId: unpaid.id, provider: 'VNPAY' }), 1);
    }
    for (const [index, mode] of ['GYM', 'POOL', 'HOTEL', 'TICKETS'].entries()) {
      const credentials = { phone: `090123452${index}`, password: 'counter-test-password-1' };
      const user = await expectJson(await request('/auth/register', 'POST',
        { ...credentials, name: 'Quản lý quầy', citizenId: `00000000002${index}`, issuedOn: '2024-05-01' }));
      userIds.push(user.id);
      const { accessToken: owner } = await expectJson(await request('/auth/login', 'POST', credentials));
      const site = await expectJson(await request('/tenants', 'POST', { name: `Quầy ${mode}`,
        branch: { name: 'Quầy chính', mode, location: { latitude: 21, longitude: 105, radiusMeters: 100 } } }, owner));
      tenantIds.push(site.id);
      assert.equal(site.bookingSlug, `quay-${mode.toLowerCase()}`);
      assert.equal(site.branches[0].bookingSlug, 'quay-chinh');
      if (index === 0) {
        const sameName = await expectJson(await request('/tenants', 'POST', { name: site.name,
          branch: { name: 'Quầy chính', mode, location: { latitude: 21, longitude: 105, radiusMeters: 100 } } }, owner));
        tenantIds.push(sameName.id);
        assert.equal(sameName.bookingSlug, `${site.bookingSlug}--${sameName.id}`);
        const duplicateBranch = await expectJson(await request(`/tenants/${site.id}/branches`, 'POST',
          { name: 'Quầy chính', mode, location: { latitude: 21, longitude: 105, radiusMeters: 100 } }, owner));
        assert.equal(duplicateBranch.bookingSlug, `quay-chinh--${duplicateBranch.id}`);
      }
      const branchId = site.branches[0].id;
      const root = `/tenants/${site.id}/branches/${branchId}`;
      const scope = { tenantId: new mongoose.Types.ObjectId(site.id), branchId: new mongoose.Types.ObjectId(branchId) };
      const item = await expectJson(await request(`${root}/warehouse/items`, 'POST',
        { name: 'Nước suối', code: 'NUOC', barcode: '8930123456789', unit: 'chai', minimum: '2', ...(index === 0 && { size: 'M' }) }, owner));
      const itemPath = `${root}/warehouse/items/${item.id}`;
      const readItem = async (token = owner) => expectJson(await request(itemPath, 'GET', undefined, token), 200);
      const updateLot = async (action: string, expiresOn: string | null, revision: number, key?: string, token = owner) =>
        request(`${itemPath}/lots`, 'PATCH', { action, expiresOn, revision }, token, key);
      const lots = index === 0 ? [[expired, '1'], [nearest, '1'], [preferred, '1'], [latest, '2']] : [[undefined, '5']];
      await expectJson(await request(`${root}/purchases`, 'POST', { supplier: 'Kho đồ uống', method: 'CASH',
        lines: lots.map(([expiresOn, quantity]) => ({ itemId: item.id, expiresOn, quantity, unitCost: 4000, taxBps: 0 })) }, owner));
      if (index === 0) {
        const stocked = await readItem();
        assert.deepEqual(stocked.lots.map((lot: { quantity: number }) => lot.quantity), [1000, 1000, 1000, 2000]);
        assert.equal((await updateLot('PRIORITIZE', expired, stocked.revision)).status, 409);
        assert.equal((await updateLot('CONFIRM_EMPTY', nearest, stocked.revision)).status, 409);
        await expectJson(await updateLot('PRIORITIZE', preferred, stocked.revision), 200);
        assert.equal((await readItem()).priorityExpiry, preferred);
        assert.equal((await updateLot('PRIORITIZE', null, stocked.revision)).status, 409);
      }
      const listing = await expectJson(await request(`${root}/retail-products`, 'POST',
        { warehouseItemId: item.id, price: 12000, description: '' }, owner));

      // A tenant-wide product is not a stocked listing for this service counter.
      const shared = await Product.create({ tenantId: scope.tenantId, name: 'Hàng dùng chung', productType: 'RETAIL' });
      const sharedSku = await ProductVariant.create({ tenantId: scope.tenantId, productId: shared._id, sku: 'SHARED', basePrice: 1, costPrice: 0 });
      const catalog = await expectJson(await request(`${root}/products?code=8930123456789&productType=RETAIL`, 'GET', undefined, owner), 200);
      assert.deepEqual(catalog.map(({ id }: { id: string }) => id), [listing.id]);
      const variantId = catalog[0].variants[0].id;
      let checkoutItems = [{ variantId, quantity: 2 }];
      let expectedTotal = 24000;
      let expectedNames = ['Nước suối'];
      let promotionCode: string | undefined;
      const sizes = `${root}/retail-products/${listing.id}/sizes`;
      if (index === 0) {
        const sizeKey = randomUUID();
        const large = { size: 'L', price: 15000 };
        const addLarge = () => request(sizes, 'POST', large, owner, sizeKey);
        const largeVariant = await expectJson(await addLarge());
        assert.equal((await expectJson(await addLarge())).id, largeVariant.id);
        await WarehouseItem.updateOne({ _id: item.id }, { $set: { size: 'L' } });
        await expectJson(await request(`${sizes}/${largeVariant.id}`, 'PATCH', { size: 'L', price: 16000 }, owner), 200);
        const collisions = await Promise.all([
          request(sizes, 'POST', { size: 'XL', price: 19000 }, owner),
          request(sizes, 'POST', { size: 'ｘｌ', price: 20000 }, owner),
        ]);
        assert.deepEqual(collisions.map(response => response.status).sort(), [201, 409]);
        await expectJson(await request(`${root}/retail-products/${listing.id}`, 'PATCH',
          { price: 13000, description: 'Cỡ chuẩn', retailDiscountPercent: 10 }, owner), 200);
        const lookedUp = await expectJson(await request(`${root}/products?code=8930123456789&productType=RETAIL`, 'GET', undefined, owner), 200);
        assert.equal(lookedUp.length, 1);
        assert.equal(lookedUp[0].variants[0].id, variantId);
        assert.ok(lookedUp[0].variants.every((row: { barcode: string }) => row.barcode === '8930123456789'));
        assert.equal(lookedUp[0].scannedVariantIds.length, 3);
        const largeCode = lookedUp[0].variants.find((row: { id: string }) => row.id === largeVariant.id).internalBarcode;
        const scannedLarge = await expectJson(await request(`${root}/products?productType=RETAIL&code=${largeCode.toLowerCase()}`,
          'GET', undefined, owner), 200);
        assert.deepEqual(scannedLarge[0].scannedVariantIds, [largeVariant.id]);
        const stockLookup = await expectJson(await request(`${root}/warehouse/items?code=${largeCode}`, 'GET', undefined, owner), 200);
        assert.equal(stockLookup.items[0].id, item.id);
        assert.match(stockLookup.items[0].internalBarcode, /^JUEE-K-[A-F0-9]{24}$/);
        const prices = new Map(lookedUp[0].variants.map((row: { attributes: { size: string }; basePrice: number }) => [row.attributes.size, row.basePrice]));
        assert.equal(prices.get('M'), 13000);
        assert.equal(prices.get('L'), 16000);
        assert.equal(lookedUp[0].variants.find((row: { id: string }) => row.id === largeVariant.id).retailPrice, 14400);
        promotionCode = 'QUAY1900';
        await expectJson(await request(`${root}/retail-promotions`, 'POST', { code: promotionCode, name: 'Voucher tại quầy',
          kind: 'FIXED', value: 1900, minimum: 20000, productIds: [listing.id], enabled: true,
          startsAt: new Date(Date.now() - 60000).toISOString(), endsAt: new Date(Date.now() + 600000).toISOString() }, owner));
        checkoutItems = [{ variantId, quantity: 1 }, { variantId: scannedLarge[0].scannedVariantIds[0], quantity: 1 }];
        expectedTotal = 24200;
        expectedNames = ['Nước suối · M', 'Nước suối · L'];
      }
      const checkout = { method: 'CASH', productType: 'RETAIL', items: checkoutItems, expectedTotal, promotionCode };
      assert.equal((await request(`${root}/checkout`, 'POST', { ...checkout, discountAmount: 1000 }, owner)).status, 409);
      assert.equal((await request(`${root}/checkout`, 'POST',
        { ...checkout, items: [{ variantId: sharedSku.id, quantity: 1 }] }, owner)).status, 404);

      const { accessToken: cashier } = await expectJson(await request('/auth/work-mode', 'POST',
        { mode: 'STAFF', tenantId: site.id, branchId }, owner), 200);
      assert.equal((await request(`${root}/retail-products`, 'POST', { warehouseItemId: item.id, price: 1, description: '' }, cashier)).status, 403);
      if (index === 0) {
        assert.equal((await request(`${root}/retail-products/warehouse`, 'GET', undefined, cashier)).status, 403);
        assert.equal((await request(`${root}/retail-products/warehouse/unlisted`, 'GET', undefined, cashier)).status, 403);
      }
      assert.equal((await request(`${root}/retail-products/${listing.id}`, 'PATCH',
        { price: 12000, description: '', deductStock: false }, cashier)).status, 403);
      assert.equal((await request(sizes, 'POST', { size: 'S', price: 9000 }, cashier)).status, 403);
      const key = randomUUID();
      const sell = () => request(`${root}/checkout`, 'POST', checkout, cashier, key);
      const paid = await expectJson(await sell());
      assert.equal(paid.bill.status, 'PAID');
      assert.equal(paid.bill.totalAmount, expectedTotal);
      if (promotionCode) {
        assert.deepEqual(paid.order.items.map((line: { unitPrice: number }) => line.unitPrice), [11700, 14400]);
        assert.equal(paid.bill.discountAmount, 1900);
      }
      assert.equal((await expectJson(await sell())).bill.id, paid.bill.id);
      assert.equal((await WarehouseItem.findById(item.id).lean())?.onHand, 3000);
      const orders = await expectJson(await request(`${root}/orders`, 'GET', undefined, cashier), 200);
      assert.deepEqual(orders[0].items.map((line: { name: string }) => line.name), expectedNames);
      assert.equal((await updateLot('PRIORITIZE', null, 0, undefined, cashier)).status, 403);
      assert.equal((await request(`${root}/payments/${paid.payment.id}/refunds`, 'POST',
        { amount: expectedTotal, reason: 'Khách trả hàng' }, cashier)).status, 403);

      const { accessToken: manager } = await expectJson(await request('/auth/work-mode', 'POST',
        { mode: 'MANAGEMENT', password: credentials.password }, cashier), 200);
      if (index === 0) {
        const order = await Order.findById(orders[0].id).lean();
        assert.deepEqual(order?.items.map(line => line.stockLots?.[0]?.expiresOn), [preferred, nearest]);
        const remaining = await readItem(manager);
        assert.equal(remaining.priorityExpiry, undefined);
        assert.deepEqual(remaining.lots, [{ expiresOn: expired, quantity: 1000 }, { expiresOn: nearest, quantity: 0 },
          { expiresOn: preferred, quantity: 0 }, { expiresOn: latest, quantity: 2000 }]);
        const key = randomUUID();
        await expectJson(await updateLot('CONFIRM_EMPTY', preferred, remaining.revision, key, manager), 200);
        await expectJson(await updateLot('CONFIRM_EMPTY', preferred, remaining.revision, key, manager), 200);
        assert.deepEqual((await readItem(manager)).lots, remaining.lots.filter((lot: { expiresOn: string }) => lot.expiresOn !== preferred));
      }
      const report = await expectJson(await request(`${root}/accounting?period=all`, 'GET', undefined, manager), 200);
      assert.equal(report.sales.total, expectedTotal);
      assert.equal(report.memberPayments.total + report.hotelPayments.total + report.ticketPayments.total, 0);
      await expectJson(await request(`${root}/payments/${paid.payment.id}/refunds`, 'POST',
        { amount: expectedTotal, reason: 'Khách trả hàng' }, manager));
      assert.equal((await WarehouseItem.findById(item.id).lean())?.onHand, 5000);
      if (index === 0) {
        const restored = await readItem(manager);
        assert.ok(restored.lots.some((lot: { expiresOn: string; quantity: number }) => lot.expiresOn === preferred && lot.quantity === 1000));
        const move = (body: object) => request(`${root}/warehouse/movements`, 'POST', { itemId: item.id, note: 'Kiểm kho', ...body }, manager);
        const issued = await expectJson(await move({ operation: 'ISSUE', quantity: '1', revision: restored.revision }));
        assert.deepEqual(issued.lotAllocation, [{ expiresOn: nearest, quantity: 1000 }]);
        const recounted = await expectJson(await move({ operation: 'COUNT', quantity: '5', revision: issued.itemRevision,
          countedLots: [{ expiresOn: expired, quantity: '1' }, { expiresOn: nearest, quantity: '2' },
            { expiresOn: preferred, quantity: '0' }, { expiresOn: latest, quantity: '2' }] }));
        assert.deepEqual(recounted.lotsAfter, [{ expiresOn: expired, quantity: 1000 }, { expiresOn: nearest, quantity: 2000 },
          { expiresOn: preferred, quantity: 0 }, { expiresOn: latest, quantity: 2000 }]);
        await expectJson(await move({ operation: 'RECEIPT', quantity: '3', revision: recounted.itemRevision, expiresOn: preferred }));
        assert.ok((await readItem(manager)).lots.some((lot: { expiresOn: string; quantity: number }) => lot.expiresOn === preferred && lot.quantity === 3000));
      }

      const paidAt = new Date(Date.parse(paid.bill.createdAt) + 1000);
      const actorId = new mongoose.Types.ObjectId(user.id);
      let service;
      if (mode === 'HOTEL') {
        const publicLink = `/bookings/${site.bookingSlug}/${site.branches[0].bookingSlug}`;
        const oldLink = `/bookings/${site.id}/${branchId}`;
        const queuePath = `${root}/booking-requests`;
        const settings = `${queuePath}/settings`;
        const cover = `${queuePath}/cover`;
        assert.equal((await request(publicLink)).status, 404);
        assert.equal((await request(queuePath)).status, 401);
        const delegatedCredentials = { phone: '0901234545', password: credentials.password };
        const delegatedUser = await expectJson(await request('/auth/register', 'POST',
          { ...delegatedCredentials, name: 'Quản lý đặt trước', citizenId: '000000000045', issuedOn: '2024-05-01' }));
        userIds.push(delegatedUser.id);
        await Membership.create({ tenantId: scope.tenantId, userId: delegatedUser.id, role: 'MANAGER', branchIds: [scope.branchId] });
        const { accessToken: delegated } = await expectJson(await request('/auth/login', 'POST', delegatedCredentials));
        assert.equal((await request(settings, 'PATCH', { enabled: true }, delegated)).status, 403);
        async function coverForm(background: string) {
          const bytes = await sharp({ create: { width: 1600, height: 900, channels: 3, background } }).png().toBuffer();
          const form = new FormData();
          form.set('image', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'cover.png');
          return form;
        }
        assert.equal((await request(cover, 'PATCH', await coverForm('#274f42'), delegated)).status, 403);
        await expectJson(await request(settings, 'PATCH', { enabled: true }, manager), 200);
        assert.deepEqual(await expectJson(await request(publicLink), 200), { storeName: site.name, branchName: 'Quầy chính', mode });
        await expectJson(await request(settings, 'PATCH', { enabled: false }, manager), 200);
        const firstCover = await expectJson(await request(cover, 'PATCH', await coverForm('#274f42'), manager), 200);
        const firstPublicCover = `${oldLink}/cover/${firstCover.coverVersion}`;
        assert.equal((await request(firstPublicCover)).status, 404);
        assert.equal((await request(`${cover}/${firstCover.coverVersion}`, 'GET', undefined, delegated)).status, 403);
        const preview = await request(`${cover}/${firstCover.coverVersion}`, 'GET', undefined, manager);
        assert.equal(preview.status, 200);
        assert.equal(preview.headers.get('content-type'), 'image/webp');
        assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width, 1440);
        await expectJson(await request(settings, 'PATCH', { enabled: true }, manager), 200);
        assert.equal((await expectJson(await request(publicLink), 200)).coverUrl, '/api/v1' + firstPublicCover);
        assert.equal((await request(firstPublicCover)).status, 200);
        const nextCover = await expectJson(await request(cover, 'PATCH', await coverForm('#694d37'), manager), 200);
        assert.notEqual(nextCover.coverVersion, firstCover.coverVersion);
        assert.equal((await request(firstPublicCover)).status, 404);
        const nextPublicCover = `${oldLink}/cover/${nextCover.coverVersion}`;
        assert.equal((await request(nextPublicCover)).status, 200);
        await expectJson(await request(cover, 'DELETE', undefined, manager), 200);
        assert.equal((await request(nextPublicCover)).status, 404);
        assert.equal((await expectJson(await request(publicLink), 200)).coverUrl, undefined);
        const hotelPackage = await HotelPackage.create({ ...scope, name: 'Gói sáu giờ', durationHours: 6, price: 100000 });
        const submission = { guestName: 'Khách đặt trước', phone: '0901234567', partySize: 2, note: 'Đến sớm',
          startsAt: new Date(Date.now() + 86_400_000).toISOString(), endsAt: new Date(Date.now() + 90_000_000).toISOString() };
        assert.equal((await request(publicLink, 'POST', { ...submission, endsAt: submission.startsAt })).status, 400);
        const key = randomUUID();
        const withPackage = { ...submission, endsAt: undefined, optionId: hotelPackage.id };
        const booking = await expectJson(await request(publicLink, 'POST', withPackage, undefined, key));
        assert.deepEqual(await expectJson(await request(oldLink, 'POST', withPackage, undefined, key)), booking);
        assert.deepEqual(Object.keys(booking), ['id']);
        const pending = await expectJson(await request(`${queuePath}?desk=1`, 'GET', undefined, delegated), 200);
        assert.equal(pending.bookingPath, '/dat-truoc/quay-hotel/quay-chinh');
        assert.deepEqual(pending.items.map((item: { id: string }) => item.id), [booking.id]);
        assert.equal(pending.items[0].phone, '+84901234567');
        assert.deepEqual(pending.items[0].option, { optionId: hotelPackage.id, name: hotelPackage.name });
        assert.equal(Date.parse(pending.items[0].endsAt) - Date.parse(submission.startsAt), 6 * 3_600_000);
        const reviewPath = `${queuePath}/${booking.id}`;
        await expectJson(await request(`${reviewPath}?desk=1`, 'PATCH', { status: 'CONFIRMED' }, delegated), 200);
        assert.equal((await request(reviewPath, 'PATCH', { status: 'DECLINED' }, manager)).status, 409);
        await expectJson(await request(`/tenants/${site.id}`, 'PATCH', { name: 'Khách sạn đã đổi tên' }, manager), 200);
        assert.equal((await expectJson(await request(publicLink), 200)).storeName, 'Khách sạn đã đổi tên');
        await expectJson(await request(settings, 'PATCH', { enabled: false }, manager), 200);
        assert.deepEqual(await expectJson(await request(publicLink), 404), { code: 'BOOKING_PAUSED', message: 'Đã dừng nhận khách' });
        assert.equal((await expectJson(await request(publicLink, 'POST', submission), 404)).code, 'BOOKING_PAUSED');
        const confirmed = await expectJson(await request(`${queuePath}?status=CONFIRMED`, 'GET', undefined, manager), 200);
        assert.equal(confirmed.enabled, false);
        assert.deepEqual(confirmed.items.map((item: { id: string }) => item.id), [booking.id]);

        const stay = { ...scope, roomId: new mongoose.Types.ObjectId(), roomCode: 'P101', guestName: 'Khách lưu trú', phone: '0900000001',
          guestCount: 1, startsOn: today, endsOn: shiftDays(today, 1), nightlyRate: 250000, amount: 250000 };
        await HotelBooking.create({ ...stay, status: 'CHECKED_IN' });
        const room = await HotelBooking.create({ ...stay, status: 'CHECKED_OUT', paymentMethod: 'TRANSFER', paidAt });
        service = { id: room.id, source: 'HOTEL', title: 'P101', customer: 'Khách lưu trú', amount: 250000, method: 'TRANSFER', status: 'PAID' };
      } else if (mode === 'TICKETS') {
        const publicLink = `/bookings/${site.id}/${branchId}`;
        const [ticketType, inactiveType] = await TicketType.create([
          { ...scope, name: 'Vé thường', price: 50000 }, { ...scope, name: 'Vé đã ẩn', price: 20000, active: false },
        ]);
        await Branch.updateOne({ _id: branchId }, { onlineBookingEnabled: true });
        assert.deepEqual((await expectJson(await request(publicLink), 200)).options, [{ id: ticketType.id, name: ticketType.name }]);
        const requestData = { guestName: 'Khách đặt vé', phone: '0900000002', partySize: 2, startsAt: new Date(Date.now() + 86_400_000).toISOString() };
        assert.equal((await request(publicLink, 'POST', requestData)).status, 400);
        assert.equal((await request(publicLink, 'POST', { ...requestData, optionId: inactiveType.id })).status, 409);
        const booked = await expectJson(await request(publicLink, 'POST', { ...requestData, optionId: ticketType.id }));
        const selection = (await BookingRequest.findById(booked.id).lean().orFail()).option;
        assert.equal(selection?.optionId.toString(), ticketType.id);
        const ticketDesk = await expectJson(await request(`${root}/booking-requests?desk=1`, 'GET', undefined, manager), 200);
        assert.equal(ticketDesk.items[0].option.name, ticketType.name);
        await expectJson(await request(`${root}/booking-requests/settings?desk=1`, 'PATCH', { enabled: false }, manager), 200);
        assert.equal((await expectJson(await request(publicLink), 404)).message, 'Đã dừng bán vé');
        const ticket = await TicketSale.create({ ...scope, actorId, typeId: new mongoose.Types.ObjectId(), typeName: 'Vé vào cửa',
          buyerName: 'Khách mua vé', buyerPhone: '0900000002', unitPrice: 50000, quantity: 2, amount: 100000,
          paymentMethod: 'CASH', paidAt, refundedAt: paidAt });
        service = { id: ticket.id, source: 'TICKET', title: 'Vé vào cửa', customer: 'Khách mua vé', amount: 100000, method: 'CASH', status: 'REFUNDED', quantity: 2 };
      } else {
        const member = await MemberPayment.create({ ...scope, actorId, memberId: new mongoose.Types.ObjectId(), memberName: 'Hội viên mẫu',
          planId: new mongoose.Types.ObjectId(), planName: 'Gói tháng', amount: 300000, method: 'TRANSFER', paidAt });
        service = { id: member.id, source: 'MEMBER', title: 'Gói tháng', customer: 'Hội viên mẫu', amount: 300000, method: 'TRANSFER', status: 'PAID' };
      }
      const history = async (filter = '') => expectJson(await request(`${root}/payment-history${filter}`, 'GET', undefined, manager), 200);
      const serviceRow = { ...service, occurredAt: paidAt.toISOString() };
      const goodsRow = { id: paid.bill.id, occurredAt: paid.bill.createdAt, source: 'GOODS', amount: expectedTotal, status: 'REFUNDED' };
      assert.deepEqual(await history(), { items: [serviceRow, goodsRow], hasMore: false });
      assert.deepEqual(await history(`?source=${service.source}`), { items: [serviceRow], hasMore: false });
      assert.deepEqual(await history('?source=GOODS'), { items: [goodsRow], hasMore: false });
      assert.deepEqual(await history(`?source=${service.source === 'HOTEL' ? 'TICKET' : 'HOTEL'}`), { items: [], hasMore: false });
      if (index === 0) {
        await Bill.insertMany(Array.from({ length: 49 }, () => ({ ...scope, orderIds: [], createdAt: paidAt,
          status: 'OPEN', totalAmount: 1000, paidAmount: 0 })));
        const first = await history();
        const second = await history('?page=2');
        assert.equal(first.items.length, 50);
        assert.equal(first.hasMore, true);
        assert.equal(first.items.some((row: { status: string }) => row.status === 'OPEN'), true);
        assert.deepEqual(second, { items: [goodsRow], hasMore: false });

        const manualItem = await expectJson(await request(`${root}/warehouse/items`, 'POST',
          { name: 'Nước có ga', code: 'NGA', unit: 'chai', minimum: '0' }, manager));
        const manualListing = await expectJson(await request(`${root}/retail-products`, 'POST',
          { warehouseItemId: manualItem.id, price: 7000, description: '', deductStock: false }, manager));
        const manualProduct = `${root}/products/${manualListing.id}`;
        const productDetails = () => request(manualProduct, 'GET', undefined, manager).then(response => expectJson(response, 200));
        const untracked = await productDetails();
        assert.equal(untracked.deductStock, false);
        assert.equal(untracked.variants[0].paused, false);
        const manualCheckout = { method: 'CASH', productType: 'RETAIL',
          items: [{ variantId: untracked.variants[0].id, quantity: 2 }], expectedTotal: 14000 };
        const manualPaid = await expectJson(await request(`${root}/checkout`, 'POST', manualCheckout, manager));
        assert.equal(manualPaid.order.items[0].warehouseItemId, undefined);
        const listingPath = `${root}/retail-products/${manualListing.id}`;
        const listingBody = { price: 7000, description: '', deductStock: true };
        await expectJson(await request(listingPath, 'PATCH', listingBody, manager), 200);
        assert.equal((await productDetails()).variants[0].paused, true);
        assert.equal((await request(`${root}/checkout`, 'POST', manualCheckout, manager)).status, 409);
        await expectJson(await request(`${root}/payments/${manualPaid.payment.id}/refunds`, 'POST',
          { amount: 14000, reason: 'Khách hoàn hàng' }, manager));
        assert.equal(await WarehouseMovement.countDocuments({ ...scope, itemId: manualItem.id }), 0);

        const listingStock = `${root}/retail-products/warehouse`;
        const batchPath = `${root}/retail-products/bulk`;
        const [batchItemA, batchItemB] = await WarehouseItem.insertMany(['A', 'B'].map(code => ({ ...scope,
          name: `Đăng nhiều ${code}`, code: `BULK-${code}`, unit: 'cái', minimum: 0 })));
        const items = [{ warehouseItemId: batchItemA.id, price: 12500 }, { warehouseItemId: batchItemB.id, price: 29000 }];
        const stockStatus = (status: string, q = '') => request(`${listingStock}?status=${status}&q=${q}`, 'GET', undefined, manager)
          .then(response => expectJson(response, 200));
        assert.deepEqual((await stockStatus('UNLISTED')).items.map(({ id }: { id: string }) => id), [batchItemA.id, batchItemB.id]);
        assert.deepEqual((await stockStatus('LISTED', '8930123456789')).items.map(({ id }: { id: string }) => id), [item.id]);
        await expectJson(await request(manualProduct, 'DELETE', undefined, manager), 200);
        assert.deepEqual((await stockStatus('ARCHIVED')).items.map(({ id }: { id: string }) => id), [manualItem.id]);
        assert.equal((await request(batchPath, 'POST', { items: [...items, { warehouseItemId: manualItem.id, price: 1 }] }, manager)).status, 409);
        assert.equal(await Product.countDocuments({ warehouseItemId: { $in: [batchItemA._id, batchItemB._id] } }), 0);
        const batchKey = randomUUID();
        const listBatch = () => request(batchPath, 'POST', { items, deductStock: false }, manager, batchKey).then(response => expectJson(response));
        assert.deepEqual(await listBatch(), { count: 2 });
        assert.deepEqual(await listBatch(), { count: 2 });
        assert.deepEqual((await stockStatus('UNLISTED')).items, []);
        const listed = await expectJson(await request(`${root}/products?productType=RETAIL&q=BULK-`, 'GET', undefined, manager), 200);
        assert.deepEqual(listed.map((row: { deductStock: boolean; variants: Array<{ basePrice: number }> }) => [row.deductStock, row.variants[0].basePrice]),
          [[false, 12500], [false, 29000]]);

        const acrossPages = await WarehouseItem.insertMany(Array.from({ length: 51 }, (_, index) => {
          const code = `PAGE-${String(index).padStart(2, '0')}`;
          return { ...scope, name: code, code, unit: 'cái' };
        }));
        const firstPage = await stockStatus('UNLISTED');
        assert.equal(firstPage.items.length, 50);
        assert.equal(firstPage.hasMore, true);
        const allUnlisted = await expectJson(await request(`${listingStock}/unlisted`, 'GET', undefined, manager), 200);
        assert.deepEqual(allUnlisted.map(({ id }: { id: string }) => id), acrossPages.map(row => row.id));
      }
    }
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await exited;
    try {
      const tenantId = { $in: tenantIds.map(id => new mongoose.Types.ObjectId(id)) };
      await Promise.all([AuditLog, Bill, BookingRequest, Branch, BranchProductStock, DiningTable, DishRecipe, GuestSession, HotelBooking, HotelPackage, IdempotencyRecord, IngredientShortage,
        IncomingTransfer, KitchenTicket, MemberPayment, Membership, Order, OutboxEvent, Payment, PaymentIntent, Product, ProductVariant, PurchaseReceipt, Refund, Subscription, TableSession,
        TicketSale, TicketType, UnavailableProduct, VnpayMerchant, WarehouseItem, WarehouseMovement].map(model => model.collection.deleteMany({ tenantId })));
      await Tenant.deleteMany({ _id: tenantId });
      await UserSession.deleteMany({ userId: { $in: userIds } });
      await User.deleteMany({ _id: { $in: userIds } });
    } finally {
      await mongoose.disconnect();
    }
  }
});
