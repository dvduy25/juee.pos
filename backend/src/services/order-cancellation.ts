import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import { logChange, recordEvent, type Scope } from '../middleware/business-access';
import { Bill, KitchenTicket, Order, Payment, PaymentIntent } from '../models';
import { requireNoVnpayPayment, restoreOrderIngredients, restoreOrderStock } from './sales';

export async function cancelOrderItems(scope: Scope, order: InstanceType<typeof Order>, actorId: string,
  { reason, itemId }: { reason: string; itemId?: string }, session: ClientSession) {
  const food = !!(order.tableSessionId || order.takeaway);
  if (itemId && !food) throw new ConflictException('Chỉ hủy từng món cho đơn nhà hàng hoặc quán nước.');
  const items = order.items.filter(item => !item.cancelReason && (!itemId || item._id.equals(itemId)));
  if (!items.length) throw new ConflictException('Món đã hủy hoặc không thuộc đơn này.');
  const ticket = await KitchenTicket.findOne({ ...scope, orderId: order._id }).session(session);
  if (!food && ticket?.items.some(item => item.status !== 'NEW')) throw new ConflictException('Bếp đã xử lý món của đơn này.');
  const stages = new Map(ticket?.items.map(item => [String(item.orderItemId), item]));
  const toRestore = items.filter(item => !food || order.status === 'PLACED' || stages.get(String(item._id))?.status === 'NEW');
  await restoreOrderStock(scope, [order], { note: itemId ? 'Hoàn tồn do hủy món' : 'Hoàn tồn do hủy đơn', actorId, referenceId: order._id,
    selected: toRestore.filter(item => item.warehouseItemId && item.quantity > (item.returnedQuantity ?? 0))
      .map(item => ({ lineId: String(item._id), quantity: item.quantity - (item.returnedQuantity ?? 0) })) }, session);
  await restoreOrderIngredients(scope, order, new Set(toRestore.map(item => String(item._id))), actorId, session);
  if (ticket) {
    for (const item of items) {
      const stage = stages.get(String(item._id));
      if (!stage) continue;
      if (stage.status === 'SERVED') stage.cancelConfirmedAt = new Date();
      stage.status = 'CANCELED';
      stage.cancelReason = reason;
    }
    await ticket.save({ session });
  }
  if (food) for (const item of items) item.cancelReason = reason;
  const remaining = order.items.filter(item => !item.cancelReason);
  if (!itemId || !remaining.length) {
    order.status = 'CANCELED';
    order.cancelReason = reason;
  }
  if (food) {
    order.subtotal = remaining.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    order.totalAmount = order.subtotal;
  }
  await order.save({ session });
  await logChange(scope, actorId, itemId ? 'ORDER_ITEM_CANCEL' : 'ORDER_CANCEL', order._id, session, { reason, itemId });
  await recordEvent(scope, order.status === 'CANCELED' ? 'order.cancelled' : 'kitchen.updated', order._id, session);
  return order.toObject();
}

export async function voidUnpaidOrderBills(scope: Scope, bills: InstanceType<typeof Bill>[], actorId: string,
  reason: string, session: ClientSession) {
  const active = bills.filter(bill => bill.status !== 'VOID');
  if (active.some(bill => bill.status !== 'OPEN' || bill.paidAmount !== 0) || (active.length &&
    await Payment.exists({ ...scope, billId: { $in: active.map(bill => bill._id) } }).session(session))) {
    throw new ConflictException('Đơn đã ghi nhận thanh toán. Hãy xử lý trong Hóa đơn và hoàn tiền.');
  }
  for (const bill of active) {
    await requireNoVnpayPayment(scope, bill._id, session);
    bill.status = 'VOID';
    await bill.save({ session });
    await PaymentIntent.updateMany({ ...scope, billId: bill._id, status: 'PENDING' }, { $min: { expiresAt: new Date() } }, { session });
    await logChange(scope, actorId, 'BILL_VOID', bill._id, session, { reason });
  }
}
