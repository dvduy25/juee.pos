import { ConflictException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import type { Scope } from '../middleware/business-access';
import { IngredientShortage } from '../models';
import { applyStockLotChanges, type StockLot } from './stock-lots';

export async function coverIngredientShortages(scope: Scope, itemId: Types.ObjectId, received: StockLot, session: ClientSession) {
  let toCover = received.quantity;
  const debts = IngredientShortage.find({ ...scope, itemId, remaining: { $gt: 0 } })
    .sort('createdAt _id').session(session).cursor();
  try {
    for await (const debt of debts) {
      const quantity = Math.min(toCover, debt.remaining);
      debt.remaining -= quantity;
      debt.set('coveredLots', applyStockLotChanges(debt.coveredLots ?? [], [{ expiresOn: received.expiresOn, quantity }]));
      await debt.save({ session });
      toCover -= quantity;
      if (!toCover) return;
    }
    throw new ConflictException('Số lượng nguyên liệu cần bù vừa thay đổi. Hãy tải lại và thử lại.');
  } finally {
    await debts.close();
  }
}
