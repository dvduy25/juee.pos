import { ConflictException } from '@nestjs/common';
import { facilityToday } from './membership-plans';

export type StockLot = { expiresOn?: string | null; quantity: number };
type Stock = { onHand: number; expiresOn?: string | null; lots?: readonly StockLot[] | null };
const byExpiry = (a: StockLot, b: StockLot) => (a.expiresOn ?? '~') < (b.expiresOn ?? '~') ? -1 :
  (a.expiresOn ?? '~') > (b.expiresOn ?? '~') ? 1 : 0;

export function stockLots(item: Stock): readonly StockLot[] {
  return item.lots ?? (item.onHand ? [{ expiresOn: item.expiresOn ?? null, quantity: item.onHand }] : []);
}

export function availableStock(item: Stock, today = facilityToday()) {
  return stockLots(item).reduce((sum, lot) => sum + (!lot.expiresOn || lot.expiresOn >= today ? lot.quantity : 0), 0);
}

export function stockLotChanges(before: readonly StockLot[], after: readonly StockLot[]) {
  const changes = new Map<string | null, number>();
  for (const lot of before) changes.set(lot.expiresOn ?? null, (changes.get(lot.expiresOn ?? null) ?? 0) - lot.quantity);
  for (const lot of after) changes.set(lot.expiresOn ?? null, (changes.get(lot.expiresOn ?? null) ?? 0) + lot.quantity);
  return [...changes].filter(([, quantity]) => quantity !== 0).map(([expiresOn, quantity]) => ({ expiresOn, quantity }));
}

export function applyStockLotChanges(before: readonly StockLot[], changes: readonly StockLot[]) {
  return stockLotChanges([], [...before, ...changes]).map(lot => {
    if (lot.quantity < 0) throw new ConflictException('Số lượng vượt tồn của lô theo hạn sử dụng. Hãy kiểm tra lại lô.');
    return lot;
  }).sort(byExpiry);
}

export function keepDepletedLots(before: readonly StockLot[], after: readonly StockLot[]) {
  const dates = new Set(after.map(lot => lot.expiresOn));
  return [...after, ...before.flatMap(lot => lot.expiresOn && !dates.has(lot.expiresOn)
    ? [{ expiresOn: lot.expiresOn, quantity: 0 }] : [])].sort(byExpiry);
}

// Keep the original allocation order so successive partial returns restore different portions of the same sale.
export function sliceStockLots<T extends StockLot>(lots: readonly T[], offset: number, quantity: number): T[] {
  const result: T[] = [];
  for (const lot of lots) {
    const start = Math.min(lot.quantity, offset);
    offset -= start;
    const used = Math.min(lot.quantity - start, quantity);
    if (used) result.push({ ...lot, quantity: used });
    quantity -= used;
    if (!quantity) break;
  }
  if (quantity) throw new ConflictException('Số lượng xuất vượt tồn hiện tại.');
  return result;
}

export function issueStockLots(lots: readonly StockLot[], quantity: number, today = facilityToday(), priorityExpiry?: string | null) {
  const available = lots.filter(lot => lot.quantity > 0 && (!lot.expiresOn || lot.expiresOn >= today))
    .map(({ expiresOn, quantity }) => ({ expiresOn: expiresOn ?? null, quantity }))
    .sort(byExpiry);
  const preferred = priorityExpiry ? available.findIndex(lot => lot.expiresOn === priorityExpiry) : -1;
  if (preferred > 0) available.unshift(...available.splice(preferred, 1));
  return sliceStockLots(available, 0, quantity);
}

export function stockAlertFilters(today: string, soonUntil: string) {
  const lots = { $ifNull: ['$lots', [{ expiresOn: { $ifNull: ['$expiresOn', null] }, quantity: '$onHand' }]] };
  const available = { $sum: { $map: { input: lots, as: 'lot', in: { $cond: [{ $or: [
    { $eq: [{ $ifNull: ['$$lot.expiresOn', null] }, null] }, { $gte: ['$$lot.expiresOn', today] },
  ] }, '$$lot.quantity', 0] } } } };
  const low = { $expr: { $and: [{ $gt: [available, 0] }, { $lte: [available, '$minimum'] }] } };
  const empty = { $expr: { $eq: [available, 0] } };
  const expires = (condition: object) => ({ $expr: { $gt: [{ $size: { $filter: { input: lots, as: 'lot', cond: { $and: [
    { $gt: ['$$lot.quantity', 0] }, { $ne: [{ $ifNull: ['$$lot.expiresOn', null] }, null] }, condition,
  ] } } } }, 0] } });
  const soon = expires({ $and: [{ $gte: ['$$lot.expiresOn', today] }, { $lte: ['$$lot.expiresOn', soonUntil] }] });
  const expired = expires({ $lt: ['$$lot.expiresOn', today] });
  return { LOW: low, EMPTY: empty, SOON: soon, EXPIRED: expired };
}
