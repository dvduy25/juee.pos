import mongoose, { type ClientSession, type Types } from 'mongoose';
import type { Scope } from '../middleware/business-access';
import { CashEntry, HotelBooking, MemberPayment, Payment, PurchaseReceipt, Refund, Shift, TicketRefund, TicketSale } from '../models';

export function cashierShift(scope: Scope, actorId: string | undefined, session: ClientSession, at?: Date) {
  if (!actorId) return null;
  return Shift.findOne({ ...scope, openedBy: actorId, status: 'OPEN', ...(at && { createdAt: { $lte: at } }) })
    .select('_id registerId').sort('-createdAt -_id').session(session).lean();
}

export async function shiftTotals(scope: Scope, shift: { _id: Types.ObjectId; openingCash: number }, session?: ClientSession) {
  function totals(model: { collection: { name: string } }, method = 'method', amount = 'amount') {
    return mongoose.connection.db!.collection(model.collection.name).aggregate<{ _id: string; amount: number }>([
      { $match: { ...scope, shiftId: shift._id } },
      { $group: { _id: `$${method}`, amount: { $sum: `$${amount}` } } },
    ], { session }).toArray().then(rows => new Map(rows.map(row => [row._id, row.amount])));
  }
  // The same MongoDB transaction also freezes the closing figures.
  const payments = await totals(Payment);
  const stays = await totals(HotelBooking, 'paymentMethod');
  const memberships = await totals(MemberPayment);
  const tickets = await totals(TicketSale);
  const refunds = await totals(Refund);
  const ticketRefunds = await totals(TicketRefund);
  const purchases = await totals(PurchaseReceipt, 'method', 'totalAmount');
  const manual = await totals(CashEntry, 'direction');
  const proceeds = [payments, stays, memberships, tickets];
  const sales = (method: string) => proceeds.reduce((sum, rows) => sum + (rows.get(method) ?? 0), 0);
  const cashSales = sales('CASH');
  const transfers = sales('TRANSFER');
  const cashRefunds = (refunds.get('CASH') ?? 0) + (ticketRefunds.get('CASH') ?? 0);
  const cashIn = manual.get('IN') ?? 0;
  const cashOut = (manual.get('OUT') ?? 0) + (purchases.get('CASH') ?? 0);
  return { cashSales, transfers, cashRefunds, cashIn, cashOut, expectedCash: shift.openingCash + cashSales - cashRefunds + cashIn - cashOut };
}
