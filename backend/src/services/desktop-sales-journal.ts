import mongoose, { type ClientSession } from 'mongoose';
import { z } from 'zod';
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

const database = () => mongoose.connection.db!;
const sequence = () => database().collection<Sequence>('DesktopRetailSequence');
const sales = <T extends SaleIdentity>() => database().collection<Entry<T>>('DesktopRetailSales');
export const saleCursors = () => database().collection<Cursor>('DesktopRetailCursor');
export const saleScopeId = (scope: SyncScope, channel: SaleChannel = 'retail') =>
  `${channel === 'restaurant' ? 'restaurant/' : ''}${scope.tenantId}/${scope.branchId}`;
const logId = (id: string, position: number) => `${id}/${String(position).padStart(16, '0')}`;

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
  const heads = await sequence().find({}).toArray();
  const cursors = new Map((await saleCursors().find({}).toArray()).map(item => [item._id, item.pushed ?? 0]));
  return heads.reduce((total, item) => total + Math.max(0, item.position - (cursors.get(item._id) ?? 0)), 0);
}

export async function saleQueue(id: string, page: number) {
  const [head, cursor] = await Promise.all([sequence().findOne({ _id: id }), saleCursors().findOne({ _id: id })]);
  const pushed = cursor?.pushed ?? 0;
  const fields = { position: 1, 'sale.billId': 1, 'sale.paidAt': 1, 'sale.totalAmount': 1 };
  const range = { $gt: logId(id, pushed), $lte: logId(id, head?.position ?? 0) };
  const [waiting, recent] = await Promise.all([
    sales().find({ _id: range }, { projection: fields }).sort('_id').skip((page - 1) * syncPageSize).limit(syncPageSize).toArray(),
    page === 1 && pushed > 0 ? sales().find({ _id: { $gt: logId(id, 0), $lte: logId(id, pushed) } }, { projection: fields })
      .sort({ _id: -1 }).limit(5).toArray() : [],
  ]);
  return { waiting: Math.max(0, (head?.position ?? 0) - pushed), incomingIssue: cursor?.pullIssue,
    entries: [...waiting.map(({ position, sale }) => ({ ...sale, sent: false,
      detail: cursor?.pushIssue?.position === position ? cursor.pushIssue.detail : undefined })),
    ...recent.map(({ sale }) => ({ ...sale, sent: true }))] };
}
