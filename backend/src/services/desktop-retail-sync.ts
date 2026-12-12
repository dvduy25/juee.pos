import { ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import mongoose, { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import type { Scope } from '../middleware/business-access';
import { logChange, recordEvent } from '../middleware/business-access';
import { Bill, Branch, Customer, Membership, Order, Payment, Product, ProductVariant, Tenant, WarehouseItem, retailBranchModes } from '../models';
import { objectId } from '../validators/common';
import { localDesktop } from './desktop-mode';
import { requireBusinessAvailable } from './tenants';
import { recordWarehouseMovement, warehouseSaleNote } from './warehouse';

const money = z.number().int().nonnegative().safe();
const short = z.string().max(500);
const scopeFields = { tenantId: objectId, branchId: objectId };
export const syncScope = z.object(scopeFields).strict();
export type SyncScope = z.infer<typeof syncScope>;
const lot = z.object({ itemId: objectId, quantity: money.positive(), expiresOn: z.string().date().nullable().optional() }).strict();
const line = z.object({
  id: objectId, productId: objectId, variantId: objectId, warehouseItemId: objectId.optional(),
  name: short, sku: short, unitPrice: money, quantity: z.number().int().min(1).max(1000), unitCost: money.optional(),
  modifiers: z.array(z.object({ name: short, additionalPrice: money }).strict()).max(50), note: short.optional(),
  stockLots: z.array(lot).max(500).optional(),
}).strict().refine(item => {
  const lots = item.stockLots ?? [];
  return lots.every(row => row.itemId === item.warehouseItemId) &&
    lots.reduce((sum, row) => sum + row.quantity, 0) === (item.warehouseItemId ? item.quantity * 1000 : 0);
}, 'Lô hàng của giao dịch không hợp lệ.');

export const retailSale = z.object({
  orderId: objectId, billId: objectId, paymentId: objectId, orderAt: z.string().datetime(),
  billedAt: z.string().datetime(), paidAt: z.string().datetime(),
  customerId: objectId.optional(), promotionCode: short.optional(), promotionName: short.optional(), promotionId: objectId.optional(),
  subtotal: money, taxAmount: money, discountAmount: money, totalAmount: money.positive(),
  items: z.array(line).min(1).max(50),
}).strict().refine(sale => {
  const subtotal = sale.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return new Set(sale.items.map(item => item.id)).size === sale.items.length &&
    new Set([sale.orderId, sale.billId, sale.paymentId]).size === 3 &&
    Number.isSafeInteger(subtotal) && subtotal === sale.subtotal && sale.discountAmount <= subtotal &&
    sale.totalAmount === subtotal - sale.discountAmount + sale.taxAmount;
}, 'Tổng tiền giao dịch không khớp.');

export type RetailSale = z.infer<typeof retailSale>;
export const syncPosition = z.number().int().nonnegative().safe();
export const syncPageSize = 8;
type Entry = { _id: string; position: number; sale: RetailSale };
type Sequence = { _id: string; position: number };
type Cursor = { _id: string; pushed?: number; pulled?: number };

const database = () => mongoose.connection.db!;
const sequence = () => database().collection<Sequence>('DesktopRetailSequence');
const salesLog = () => database().collection<Entry>('DesktopRetailSales');
export const retailSyncCursors = () => database().collection<Cursor>('DesktopRetailCursor');
const scopedId = (scope: SyncScope) => scope.tenantId + '/' + scope.branchId;
const logId = (scope: SyncScope, position: number) => scopedId(scope) + '/' + String(position).padStart(16, '0');

export function bsonScope(scope: SyncScope): Scope {
  return { tenantId: new Types.ObjectId(scope.tenantId), branchId: new Types.ObjectId(scope.branchId) };
}

function syncScopeIds(scope: Scope): SyncScope {
  return { tenantId: String(scope.tenantId), branchId: String(scope.branchId) };
}

export async function appendRetailSale(scope: SyncScope, sale: RetailSale, session: ClientSession) {
  const counter = await sequence().findOneAndUpdate({ _id: scopedId(scope) }, { $inc: { position: 1 } },
    { upsert: true, returnDocument: 'after', session });
  const position = counter!.position;
  await salesLog().insertOne({ _id: logId(scope, position), position, sale }, { session, ignoreUndefined: true });
}

export async function retailSalesAfter(scope: SyncScope, after: number) {
  const docs = await salesLog().find({ _id: { $gt: logId(scope, after), $lte: logId(scope, Number.MAX_SAFE_INTEGER) } })
    .sort({ _id: 1 }).limit(syncPageSize).toArray();
  return docs.map(({ position, sale }) => ({ position, sale }));
}

export async function pendingRetailSales() {
  const heads = await sequence().find({}).toArray();
  const cursors = new Map((await retailSyncCursors().find({}).toArray()).map(item => [item._id, item.pushed ?? 0]));
  return heads.reduce((total, item) => total + Math.max(0, item.position - (cursors.get(item._id) ?? 0)), 0);
}

export async function recordRetailCheckout(scope: Scope, bill: InstanceType<typeof Bill>, payment: InstanceType<typeof Payment>, session: ClientSession) {
  if (!bill.retail || bill.tableSessionId || bill.status !== 'PAID' || bill.orderIds.length !== 1 ||
      payment.method !== 'CASH' || payment.amount !== bill.totalAmount) return;
  const ids = syncScopeIds(scope);
  if (!localDesktop && !await sequence().findOne({ _id: scopedId(ids) }, { session })) return;
  const order = await Order.findOne({ ...scope, _id: bill.orderIds[0], status: 'COMPLETED', retail: true, source: 'POS', tableSessionId: null })
    .session(session).lean();
  if (!order?.createdAt || !bill.createdAt || !payment.paidAt) return;
  const parsed = retailSale.safeParse({
    orderId: String(order._id), billId: bill.id, paymentId: payment.id, orderAt: order.createdAt.toISOString(),
    billedAt: bill.createdAt.toISOString(), paidAt: payment.paidAt.toISOString(),
    customerId: order.customerId ? String(order.customerId) : undefined,
    promotionCode: order.promotionCode ?? undefined, promotionId: order.promotionId ? String(order.promotionId) : undefined,
    promotionName: order.promotionName ?? undefined,
    totalAmount: order.totalAmount, subtotal: order.subtotal, discountAmount: order.discountAmount, taxAmount: order.taxAmount ?? 0,
    items: order.items.map(item => ({
      id: String(item._id), productId: String(item.productId), variantId: String(item.variantId),
      warehouseItemId: item.warehouseItemId ? String(item.warehouseItemId) : undefined, unitCost: item.unitCost ?? undefined,
      name: item.name, sku: item.sku, unitPrice: item.unitPrice, quantity: item.quantity, note: item.note ?? undefined,
      modifiers: (item.modifiers ?? []).map(({ name, additionalPrice }) => ({ name, additionalPrice })),
      stockLots: item.stockLots?.map(row => ({ itemId: String(row.itemId), quantity: row.quantity, expiresOn: row.expiresOn })),
    })),
  });
  if (parsed.success && payment.amount === parsed.data.totalAmount) await appendRetailSale(ids, parsed.data, session);
}

export async function activateRetailScopes(scopes: SyncScope[]) {
  if (!scopes.length) return;
  await sequence().bulkWrite(scopes.map(scope => ({ updateOne: {
    filter: { _id: scopedId(scope) }, update: { $setOnInsert: { position: 0 } }, upsert: true,
  } })));
}

export async function ownedRetailScopes(ownerId: string) {
  const memberships = await Membership.find({ userId: ownerId, role: 'OWNER', disabled: { $ne: true }, archivedAt: null }).select('tenantId').lean();
  const stores = await Tenant.find({ _id: { $in: memberships.map(item => item.tenantId) }, locked: { $ne: true } }).select('_id').lean();
  const branches = await Branch.find({ tenantId: { $in: stores.map(item => item._id) }, mode: { $in: retailBranchModes } })
    .select('tenantId').lean();
  return branches.map(item => ({ tenantId: String(item.tenantId), branchId: String(item._id) }));
}

export async function authorizeRetailScope(ownerId: string, ids: SyncScope, session?: ClientSession, write = !!session) {
  const scope = bsonScope(ids);
  const membership = await Membership.findOne({ tenantId: scope.tenantId, userId: ownerId, role: 'OWNER',
    disabled: { $ne: true }, archivedAt: null }).select('_id').session(session ?? null).lean();
  const tenant = membership && await Tenant.exists({ _id: scope.tenantId, locked: { $ne: true } }).session(session ?? null);
  const branch = tenant && await Branch.exists({ _id: scope.branchId, tenantId: scope.tenantId, mode: { $in: retailBranchModes } })
    .session(session ?? null);
  if (!membership || !tenant || !branch) throw new ForbiddenException('Tài khoản không có quyền đồng bộ chi nhánh này.');
  await requireBusinessAvailable(scope.tenantId, session, write);
  if (session && write) {
    // Use the same write locks as a checkout so a lock or membership change cannot race with an import.
    await Tenant.updateOne({ _id: tenant._id }, { $set: { branchWriteToken: randomUUID() } }, { session });
    await Branch.updateOne({ _id: branch._id }, { $set: { writeToken: randomUUID() } }, { session });
    await Membership.updateOne({ _id: membership._id }, { $currentDate: { updatedAt: true } }, { session, timestamps: false });
  }
  return scope;
}

export async function receiveRetailSale(scope: Scope, actorId: string, sale: RetailSale, session: ClientSession) {
  const payment = await Payment.findOne({ ...scope, _id: sale.paymentId }).session(session).lean();
  if (payment) {
    const bill = await Bill.findOne({ ...scope, _id: sale.billId, orderIds: [new Types.ObjectId(sale.orderId)] }).session(session).lean();
    if (bill && String(payment.billId) === sale.billId && payment.method === 'CASH' && payment.amount === sale.totalAmount) return false;
    throw new ConflictException('Mã giao dịch đã được dùng cho hóa đơn khác.');
  }
  const oldBill = await Bill.exists({ _id: sale.billId }).session(session);
  const oldOrder = await Order.exists({ _id: sale.orderId }).session(session);
  if (oldBill || oldOrder) throw new ConflictException('Đơn hoặc hóa đơn đã có thay đổi. Hãy kiểm tra trước khi đồng bộ.');

  const products = await Product.find({ tenantId: scope.tenantId, _id: { $in: sale.items.map(item => item.productId) },
    $or: [{ retailBranchId: null }, { retailBranchId: scope.branchId }],
  }).select('_id warehouseItemId').session(session).lean();
  const variants = await ProductVariant.find({ tenantId: scope.tenantId, _id: { $in: sale.items.map(item => item.variantId) } })
    .select('_id productId').session(session).lean();
  const byProduct = new Map(products.map(item => [String(item._id), item]));
  const byVariant = new Map(variants.map(item => [String(item._id), String(item.productId)]));
  if (sale.items.some(line => {
    const product = byProduct.get(line.productId);
    return !product || byVariant.get(line.variantId) !== line.productId ||
      (line.warehouseItemId && String(product.warehouseItemId) !== line.warehouseItemId);
  })) throw new ConflictException('Sản phẩm hoặc mặt hàng trong đơn chưa khớp giữa web và bản Offline.');

  const lots = new Map<string, { quantity: number; expiresOn?: string | null }[]>();
  for (const item of sale.items) {
    for (const row of item.stockLots ?? []) {
      const entries = lots.get(row.itemId) ?? [];
      entries.push({ quantity: row.quantity, expiresOn: row.expiresOn });
      lots.set(row.itemId, entries);
    }
  }
  for (const [id, lotAllocation] of lots) {
    const item = await WarehouseItem.findOne({ ...scope, _id: id }).session(session);
    const quantity = lotAllocation.reduce((sum, row) => sum + row.quantity, 0);
    if (!item || item.onHand < quantity) throw new ConflictException('Kho không đủ để ghi nhận giao dịch. Hãy kiểm tra mặt hàng và số lượng.');
    await recordWarehouseMovement(scope, item, { operation: 'ISSUE', quantity, lotAllocation,
      note: warehouseSaleNote, actorId, referenceId: new Types.ObjectId(sale.orderId) }, session);
  }

  const { subtotal, discountAmount, taxAmount, totalAmount, promotionCode, promotionName } = sale;
  const customer = sale.customerId && await Customer.exists({ _id: sale.customerId, tenantId: scope.tenantId }).session(session);
  const orderAt = new Date(sale.orderAt);
  const billedAt = new Date(sale.billedAt);
  const paidAt = new Date(sale.paidAt);
  await new Order({
    ...scope, _id: sale.orderId, billId: sale.billId, actorId, ...(customer && { customerId: customer._id }),
    source: 'POS', retail: true, status: 'COMPLETED', subtotal, discountAmount, taxAmount, totalAmount,
    promotionCode, promotionName, promotionId: sale.promotionId,
    createdAt: orderAt, updatedAt: paidAt, items: sale.items.map(({ id, ...item }) => ({ _id: id, ...item })),
  }).save({ session, timestamps: false });
  await new Bill({
    ...scope, _id: sale.billId, orderIds: [sale.orderId], retail: true, status: 'PAID', totalAmount, paidAmount: totalAmount,
    subtotal, discountAmount, taxAmount, discountCode: promotionCode, promotionName, settledAt: paidAt,
    createdAt: billedAt, updatedAt: paidAt,
  }).save({ session, timestamps: false });
  await new Payment({
    ...scope, _id: sale.paymentId, billId: sale.billId, actorId, method: 'CASH', amount: totalAmount, paidAt,
    createdAt: paidAt, updatedAt: paidAt,
  }).save({ session, timestamps: false });
  await logChange(scope, actorId, 'PAYMENT_SYNC', new Types.ObjectId(sale.paymentId), session);
  await recordEvent(scope, 'payment.completed', new Types.ObjectId(sale.paymentId), session);
  return true;
}

export const retailCursorId = scopedId;
