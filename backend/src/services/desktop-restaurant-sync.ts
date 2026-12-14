import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import { logChange, recordEvent, type Scope } from '../middleware/business-access';
import { Bill, DiningTable, IngredientShortage, Order, Payment, Product, ProductVariant, TableSession, Tenant, WarehouseItem } from '../models';
import { objectId } from '../validators/common';
import { buffetAmount } from './table-checkout';
import { localDesktop } from './desktop-mode';
import { syncScopeIds } from './desktop-retail-sync';
import { appendSale, saleScopeActive, saleScopeId } from './desktop-sales-journal';
import { recordWarehouseMovement, warehouseRecipeNote } from './warehouse';

const money = z.number().int().nonnegative().safe();
const quantity = money.positive();
const short = z.string().max(500);
const date = z.string().datetime();
const use = z.object({ itemId: objectId, quantity }).strict();
const lot = use.extend({ expiresOn: z.string().date().nullish() });
const dish = z.object({
  id: objectId, productId: objectId, variantId: objectId, name: short, sku: short, quantity: quantity.max(1000), unitPrice: money,
  modifiers: z.array(z.object({ name: short, additionalPrice: money }).strict()).max(50), note: short.optional(),
  buffetIncluded: z.boolean().optional(), cancelReason: short.optional(), warehouseItemId: objectId.optional(),
  unitCost: money.optional(), ingredientCost: money.optional(), ingredientCostIncomplete: z.boolean().optional(),
  ingredients: z.array(use).max(100).optional(), stockLots: z.array(lot).max(2500).optional(), shortages: z.array(use).max(100).optional(),
}).strict();
const order = z.object({ id: objectId, orderAt: date, source: z.enum(['POS', 'QR']), tableName: short.optional(),
  subtotal: money, discountAmount: money, taxAmount: money, totalAmount: money, items: z.array(dish).min(1).max(500),
}).strict().refine(item => {
  const subtotal = item.items.reduce((sum, row) => sum + (row.cancelReason ? 0 : row.unitPrice * row.quantity), 0);
  return subtotal === item.subtotal && item.discountAmount <= subtotal && item.totalAmount === subtotal - item.discountAmount + item.taxAmount;
});
const buffet = z.object({ adults: money.max(1000), children: money.max(1000), adultPrice: money, childPrice: money, packageName: short.optional() }).strict();
const service = z.object({ id: objectId, startedAt: date, tableIds: z.array(objectId).max(100), guestCount: quantity.max(1000).optional() }).strict();

export const restaurantSale = z.object({
  billId: objectId, billedAt: date, paidAt: date, totalAmount: quantity, service: service.optional(), takeaway: z.boolean(),
  discountCode: short.optional(), discountAmount: money, buffet: buffet.optional(),
  orders: z.array(order).max(200), payments: z.array(z.object({ id: objectId, paidAt: date, amount: quantity }).strict()).min(1).max(100),
}).strict().refine(sale => {
  const subtotal = sale.orders.reduce((sum, row) => sum + row.totalAmount, sale.buffet ? buffetAmount(sale.buffet) : 0);
  const ids = [sale.billId, ...sale.orders.flatMap(row => [row.id, ...row.items.map(item => item.id)]), ...sale.payments.map(row => row.id)];
  return (sale.takeaway || !!sale.service) && (!!sale.orders.length || !!sale.buffet) && new Set(ids).size === ids.length &&
    Number.isSafeInteger(subtotal) && sale.totalAmount === subtotal - sale.discountAmount &&
    sale.totalAmount === sale.payments.reduce((sum, row) => sum + row.amount, 0);
}, 'Tổng tiền hoặc dữ liệu của hóa đơn phục vụ không khớp.');
export type RestaurantSale = z.infer<typeof restaurantSale>;

export async function recordRestaurantCheckout(scope: Scope, bill: InstanceType<typeof Bill>, session: ClientSession) {
  if (bill.retail || bill.status !== 'PAID' || !bill.createdAt || !bill.settledAt) return;
  const id = saleScopeId(syncScopeIds(scope), 'restaurant');
  if (!localDesktop && !await saleScopeActive(id, session)) return;
  if (localDesktop && await Tenant.exists({ _id: scope.tenantId, demoMode: { $ne: null } }).session(session)) return;
  const orders = await Order.find({ ...scope, _id: { $in: bill.orderIds }, billId: bill._id, status: 'COMPLETED' }).session(session).lean();
  const table = bill.tableSessionId ? await TableSession.findOne({ ...scope, _id: bill.tableSessionId, status: 'CLOSED' }).session(session).lean() : undefined;
  if (orders.length !== bill.orderIds.length || (bill.tableSessionId && !table) || (!table && orders.some(row => !row.takeaway))) return;
  const payments = await Payment.find({ ...scope, billId: bill._id }).session(session).sort('paidAt _id').lean();
  if (payments.some(payment => payment.method !== 'CASH' || payment.refundedAmount)) return;
  const shortages = await IngredientShortage.find({ ...scope, orderId: { $in: bill.orderIds } }).session(session).lean();
  const byDish = new Map<string, typeof shortages>();
  for (const row of shortages) {
    const key = String(row.orderItemId);
    const group = byDish.get(key) ?? [];
    group.push(row);
    byDish.set(key, group);
  }
  const parsed = restaurantSale.safeParse({ billId: bill.id, billedAt: bill.createdAt.toISOString(), paidAt: bill.settledAt.toISOString(),
    totalAmount: bill.totalAmount, discountCode: bill.discountCode ?? undefined, discountAmount: bill.discountAmount ?? 0,
    buffet: bill.buffet ? { adults: bill.buffet.adults, children: bill.buffet.children, adultPrice: bill.buffet.adultPrice,
      childPrice: bill.buffet.childPrice, packageName: bill.buffet.packageName ?? undefined } : undefined,
    takeaway: table?.takeaway === true || (!table && orders.every(row => row.takeaway)),
    service: table?.createdAt ? { id: String(table._id), startedAt: table.createdAt.toISOString(), tableIds: table.tableIds.map(String),
      guestCount: table.guestCount || undefined } : undefined,
    payments: payments.map(row => ({ id: String(row._id), paidAt: row.paidAt.toISOString(), amount: row.amount })),
    orders: orders.map(row => ({ id: String(row._id), source: row.source, orderAt: row.createdAt?.toISOString(), tableName: row.tableName ?? undefined,
      subtotal: row.subtotal, discountAmount: row.discountAmount, taxAmount: row.taxAmount ?? 0, totalAmount: row.totalAmount,
      items: row.items.map(item => {
        const debts = byDish.get(String(item._id)) ?? [];
        return { id: String(item._id), productId: String(item.productId), variantId: String(item.variantId), name: item.name, sku: item.sku,
          unitPrice: item.unitPrice, quantity: item.quantity, modifiers: item.modifiers?.map(({ name, additionalPrice }) => ({ name, additionalPrice })) ?? [],
          note: item.note ?? undefined, buffetIncluded: item.buffetIncluded ?? undefined, cancelReason: item.cancelReason ?? undefined,
          warehouseItemId: item.warehouseItemId ? String(item.warehouseItemId) : undefined, unitCost: item.unitCost ?? undefined,
          ingredientCost: item.ingredientCost ?? undefined, ingredientCostIncomplete: item.ingredientCostIncomplete ?? undefined,
          ingredients: item.ingredients?.map(({ itemId, quantity }) => ({ itemId: String(itemId), quantity })),
          stockLots: [...(item.stockLots ?? []).map(({ itemId, expiresOn, quantity }) => ({ itemId: String(itemId), expiresOn, quantity })),
            ...debts.flatMap(debt => (debt.coveredLots ?? []).map(({ expiresOn, quantity }) => ({ itemId: String(debt.itemId), expiresOn, quantity })))],
          shortages: debts.filter(debt => debt.remaining > 0).map(debt => ({ itemId: String(debt.itemId), quantity: debt.remaining })),
        };
      }),
    })),
  });
  if (parsed.success) await appendSale(id, parsed.data, session);
}

async function applySaleStock(scope: Scope, sale: RestaurantSale, actorId: string, session: ClientSession) {
  for (const order of sale.orders) {
    const stock = new Map<string, { lots: z.infer<typeof lot>[]; shortages: { orderItemId: string; remaining: number }[] }>();
    for (const line of order.items) {
      if (line.cancelReason) continue;
      const expected = new Map<string, number>();
      if (line.warehouseItemId) expected.set(line.warehouseItemId, line.quantity * 1000);
      for (const ingredient of line.ingredients ?? []) {
        expected.set(ingredient.itemId, (expected.get(ingredient.itemId) ?? 0) + ingredient.quantity * line.quantity);
      }
      const lots = line.stockLots ?? [];
      const shortages = line.shortages ?? [];
      for (const row of [...lots, ...shortages]) {
        const remaining = (expected.get(row.itemId) ?? 0) - row.quantity;
        if (remaining < 0) throw new ConflictException('Lượng nguyên liệu trong đơn chưa khớp.');
        expected.set(row.itemId, remaining);
      }
      if ([...expected.values()].some(Boolean)) throw new ConflictException('Đơn thiếu thông tin lô hoặc định lượng đã sử dụng.');
      for (const id of expected.keys()) {
        const entry = stock.get(id) ?? { lots: [], shortages: [] };
        entry.lots.push(...lots.filter(row => row.itemId === id));
        entry.shortages.push(...shortages.filter(row => row.itemId === id).map(row => ({ orderItemId: line.id, remaining: row.quantity })));
        stock.set(id, entry);
      }
    }
    for (const [id, entry] of stock) {
      const item = await WarehouseItem.findOne({ ...scope, _id: id }).session(session);
      if (!item) throw new ConflictException('Nguyên liệu trong đơn chưa có ở kho của chi nhánh nhận đồng bộ.');
      await recordWarehouseMovement(scope, item, { operation: 'ISSUE', quantity: entry.lots.reduce((sum, lot) => sum + lot.quantity, 0),
        lotAllocation: entry.lots, ingredientShortageChange: entry.shortages.reduce((sum, row) => sum + row.remaining, 0),
        note: warehouseRecipeNote, actorId, referenceId: new Types.ObjectId(order.id) }, session);
      if (entry.shortages.length) await IngredientShortage.insertMany(entry.shortages.map(row => ({ ...scope, ...row, itemId: id, orderId: order.id })), { session });
    }
  }
}

export async function receiveRestaurantSale(scope: Scope, actorId: string, sale: RestaurantSale, session: ClientSession) {
  const orderIds = sale.orders.map(row => row.id);
  const paymentIds = sale.payments.map(row => row.id);
  const current = await Bill.findOne({ ...scope, _id: sale.billId }).session(session).lean();
  if (current) {
    const payments = await Payment.find({ ...scope, _id: { $in: paymentIds }, billId: sale.billId, method: 'CASH' }).session(session).lean();
    const amounts = new Map(payments.map(payment => [String(payment._id), payment.amount]));
    const ids = new Set(current.orderIds.map(String));
    if (current.totalAmount === sale.totalAmount && ids.size === orderIds.length && orderIds.every(id => ids.has(id)) &&
      sale.payments.every(payment => amounts.get(payment.id) === payment.amount)) return false;
    throw new ConflictException('Hóa đơn phục vụ đã có dữ liệu khác. Hãy kiểm tra trên cả hai máy.');
  }
  if (await Order.exists({ _id: { $in: orderIds } }).session(session) || await Payment.exists({ _id: { $in: paymentIds } }).session(session) ||
    (sale.service && await TableSession.exists({ _id: sale.service.id }).session(session))) {
    throw new ConflictException('Đơn, lượt bàn hoặc khoản thu đã tồn tại ở nơi nhận. Hãy kiểm tra trước khi đồng bộ.');
  }
  const lines = sale.orders.flatMap(row => row.items);
  const products = await Product.find({ tenantId: scope.tenantId, _id: { $in: lines.map(item => item.productId) },
    $or: [{ retailBranchId: null }, { retailBranchId: scope.branchId }] }).select('_id warehouseItemId').session(session).lean();
  const byProduct = new Map(products.map(item => [String(item._id), item]));
  const variants = await ProductVariant.find({ tenantId: scope.tenantId, _id: { $in: lines.map(item => item.variantId) } })
    .select('productId').session(session).lean();
  const byVariant = new Map(variants.map(item => [String(item._id), String(item.productId)]));
  if (lines.some(line => !byProduct.has(line.productId) || byVariant.get(line.variantId) !== line.productId ||
    (line.warehouseItemId && String(byProduct.get(line.productId)?.warehouseItemId) !== line.warehouseItemId))) {
    throw new ConflictException('Thực đơn hoặc nguyên liệu liên kết chưa khớp ở chi nhánh nhận đồng bộ.');
  }
  await applySaleStock(scope, sale, actorId, session);
  const paidAt = new Date(sale.paidAt);
  if (sale.service) {
    const tables = await DiningTable.find({ ...scope, _id: { $in: sale.service.tableIds } }).select('_id').session(session).lean();
    await new TableSession({ ...scope, _id: sale.service.id, status: 'CLOSED', checkoutBillId: sale.billId, closedAt: paidAt,
      tableIds: tables.map(table => table._id), takeaway: sale.takeaway, guestCount: sale.service.guestCount, buffet: sale.buffet,
      createdAt: new Date(sale.service.startedAt), updatedAt: paidAt }).save({ session, timestamps: false });
  }
  if (sale.orders.length) await Order.insertMany(sale.orders.map(({ id, orderAt, items, ...order }) => ({ ...scope, ...order, _id: id,
    billId: sale.billId, tableSessionId: sale.service?.id, takeaway: sale.takeaway, retail: false, actorId, status: 'COMPLETED',
    createdAt: new Date(orderAt), updatedAt: paidAt, items: items.map(({ id, shortages, ...line }) => ({ ...line, _id: id })),
  })), { session, timestamps: false });
  await new Bill({ ...scope, _id: sale.billId, tableSessionId: sale.service?.id, orderIds, totalAmount: sale.totalAmount,
    paidAmount: sale.totalAmount, status: 'PAID', retail: false, discountCode: sale.discountCode, discountAmount: sale.discountAmount,
    buffet: sale.buffet, settledAt: paidAt, createdAt: new Date(sale.billedAt), updatedAt: paidAt }).save({ session, timestamps: false });
  await Payment.insertMany(sale.payments.map(row => ({ ...scope, _id: row.id, billId: sale.billId, actorId, method: 'CASH',
    amount: row.amount, paidAt: new Date(row.paidAt), createdAt: new Date(row.paidAt), updatedAt: new Date(row.paidAt),
  })), { session, timestamps: false });
  await logChange(scope, actorId, 'RESTAURANT_PAYMENT_SYNC', new Types.ObjectId(sale.billId), session);
  await recordEvent(scope, 'payment.completed', new Types.ObjectId(sale.payments.at(-1)!.id), session);
  return true;
}
