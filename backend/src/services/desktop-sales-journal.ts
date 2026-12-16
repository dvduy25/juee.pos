import mongoose, { type ClientSession } from 'mongoose';
import { z } from 'zod';
import { transaction } from '../config/db';
import { objectId } from '../validators/common';

export const syncScope = z.object({ tenantId: objectId, branchId: objectId }).strict();
export type SyncScope = z.infer<typeof syncScope>;
export type SaleChannel = 'retail' | 'restaurant';
export type SaleIdentity = { billId: string; paidAt: string; totalAmount: number };
export const syncPosition = z.number().int().nonnegative().safe();
export const syncPageSize = 8;
type Entry<T extends SaleIdentity> = { _id: string; position: number; sale: T };
type Sequence = { _id: string; position: number };
type SyncIssue = { position: number; detail: string; billId: string };
type Cursor = { _id: string; pushed?: number; pulled?: number; pushIssue?: SyncIssue; pullIssue?: SyncIssue };
export type SyncDirection = 'push' | 'pull';
export type HeldSale<T extends SaleIdentity = SaleIdentity> = Entry<T> & {
  direction: SyncDirection; dependencies: string[]; detail: string; blockedByEarlier?: boolean; retryRequested?: boolean;
};

const database = () => mongoose.connection.db!;
const sequence = () => database().collection<Sequence>('DesktopRetailSequence');
const sales = <T extends SaleIdentity>() => database().collection<Entry<T>>('DesktopRetailSales');
export const saleCursors = () => database().collection<Cursor>('DesktopRetailCursor');
const heldSales = <T extends SaleIdentity>() => database().collection<HeldSale<T>>('DesktopHeldSales');
export const saleScopeId = (scope: SyncScope, channel: SaleChannel = 'retail') =>
  `${channel === 'restaurant' ? 'restaurant/' : ''}${scope.tenantId}/${scope.branchId}`;
const logId = (id: string, position: number) => `${id}/${String(position).padStart(16, '0')}`;
const issuePrefix = (id: string, direction: SyncDirection) => `${id}/${direction}`;

function heldSaleFilter(id: string, direction: SyncDirection) {
  const prefix = issuePrefix(id, direction);
  return { _id: { $gt: logId(prefix, 0), $lte: logId(prefix, Number.MAX_SAFE_INTEGER) } };
}

export function heldSaleQueue(id: string, direction: SyncDirection) {
  return heldSales().find(heldSaleFilter(id, direction)).sort('_id');
}

export function heldSaleById<T extends SaleIdentity>(id: string) {
  return heldSales<T>().findOne({ _id: id });
}

export async function requestHeldSaleRetry(id: string) {
  await heldSales().updateMany({ $or: [heldSaleFilter(id, 'push'), heldSaleFilter(id, 'pull')] },
    { $set: { retryRequested: true } });
}

export function finishHeldSale(id: string, session?: ClientSession) {
  return heldSales().deleteOne({ _id: id }, { session });
}

export function advanceSaleCursor(id: string, direction: SyncDirection, position: number, session?: ClientSession) {
  const field = direction === 'push' ? 'pushed' : 'pulled';
  return saleCursors().updateOne({ _id: id }, { $max: { [field]: position }, $unset: { [`${direction}Issue`]: '' } }, { upsert: true, session });
}

export async function holdSale<T extends SaleIdentity>(id: string, direction: SyncDirection, entry: Pick<Entry<T>, 'position' | 'sale'>,
  dependencies: string[], detail: string, blockedByEarlier: boolean) {
  await transaction(async session => {
    await heldSales<T>().updateOne({ _id: logId(issuePrefix(id, direction), entry.position) },
      { $set: { position: entry.position, sale: entry.sale, direction, dependencies, detail, blockedByEarlier, retryRequested: false } },
      { upsert: true, session, ignoreUndefined: true });
    // A rejected entry and the scan position are saved together so the sale remains recoverable.
    await advanceSaleCursor(id, direction, entry.position, session);
  });
}

export async function appendSale(id: string, sale: SaleIdentity, session: ClientSession) {
  const counter = await sequence().findOneAndUpdate({ _id: id }, { $inc: { position: 1 } },
    { upsert: true, returnDocument: 'after', session });
  const position = counter!.position;
  await sales().insertOne({ _id: logId(id, position), position, sale }, { session, ignoreUndefined: true });
}

export async function saleEntriesAfter<T extends SaleIdentity>(id: string, after: number) {
  const docs = await sales<T>().find({ _id: { $gt: logId(id, after), $lte: logId(id, Number.MAX_SAFE_INTEGER) } })
    .sort({ _id: 1 }).limit(syncPageSize).toArray();
  return docs.map(({ position, sale }) => ({ position, sale }));
}

export function saleScopeActive(id: string, session: ClientSession) {
  return sequence().findOne({ _id: id }, { session });
}

export async function enableSaleScopes(ids: string[]) {
  if (!ids.length) return;
  await sequence().bulkWrite(ids.map(id => ({ updateOne: {
    filter: { _id: id }, update: { $setOnInsert: { position: 0 } }, upsert: true,
  } })));
}

export async function pendingSales() {
  const [heads, positions, held] = await Promise.all([
    sequence().find({}).toArray(), saleCursors().find({}).toArray(), heldSales().countDocuments({ direction: 'push' }),
  ]);
  const cursors = new Map(positions.map(item => [item._id, item.pushed ?? 0]));
  return heads.reduce((total, item) => total + Math.max(0, item.position - (cursors.get(item._id) ?? 0)), held);
}

export async function saleQueue(id: string, page: number) {
  const [head, cursor] = await Promise.all([sequence().findOne({ _id: id }), saleCursors().findOne({ _id: id })]);
  const pushed = cursor?.pushed ?? 0;
  const fields = { position: 1, 'sale.billId': 1, 'sale.paidAt': 1, 'sale.totalAmount': 1 };
  const skip = (page - 1) * syncPageSize;
  const [heldCount, incoming] = await Promise.all([heldSales().countDocuments(heldSaleFilter(id, 'push')),
    heldSaleQueue(id, 'pull').project<{ sale: Pick<SaleIdentity, 'billId'>; detail: string }>({ 'sale.billId': 1, detail: 1 }).limit(1).next()]);
  const held = skip < heldCount ? await heldSaleQueue(id, 'push').project<Pick<HeldSale, 'sale' | 'detail'>>({ ...fields, detail: 1 })
    .skip(skip).limit(syncPageSize).toArray() : [];
  const take = syncPageSize - held.length;
  const range = { $gt: logId(id, pushed), $lte: logId(id, head?.position ?? 0) };
  const [waiting, recent] = await Promise.all([
    take ? sales().find({ _id: range }, { projection: fields }).sort('_id').skip(Math.max(0, skip - heldCount)).limit(take).toArray() : [],
    page === 1 && pushed > 0 ? sales().find({ _id: { $gt: logId(id, 0), $lte: logId(id, pushed) } }, { projection: fields })
      .sort({ _id: -1 }).limit(5).toArray() : [],
  ]);
  const rejected = new Set((recent.length ? await heldSales().find({ _id: { $in: recent.map(row => logId(issuePrefix(id, 'push'), row.position)) } })
    .project<{ position: number }>({ position: 1 }).toArray() : []).map(item => item.position));
  return { waiting: Math.max(0, (head?.position ?? 0) - pushed) + heldCount, held: heldCount,
    incomingIssue: incoming ? { billId: incoming.sale.billId, detail: incoming.detail } : cursor?.pullIssue,
    entries: [...held.map(({ sale, detail }) => ({ ...sale, sent: false, detail })), ...waiting.map(({ position, sale }) => ({ ...sale, sent: false,
      detail: cursor?.pushIssue?.position === position ? cursor.pushIssue.detail : undefined })),
    ...recent.filter(({ position }) => !rejected.has(position)).map(({ sale }) => ({ ...sale, sent: true }))] };
}
