import type { ClientSession, Types } from 'mongoose';
import { logChange, type Scope } from '../middleware/business-access';
import { BuffetPackage, HotelPackage, HotelRoom, MemberPlan, TicketType, memberBranchModes, tableBranchModes } from '../models';
import { found, mongoId } from '../utils/db';
import { orderedCategories } from './categories';

export const serviceDisplayKinds = ['member-plans', 'hotel-rooms', 'hotel-packages', 'ticket-types', 'buffet-packages'] as const;
type Kind = typeof serviceDisplayKinds[number];
export const serviceDisplayRules = {
  'member-plans': { model: MemberPlan, permission: 'member-plans.manage', modes: memberBranchModes, sort: 'name' },
  'hotel-rooms': { model: HotelRoom, permission: 'hotel.manage', modes: ['HOTEL'], sort: 'code' },
  'hotel-packages': { model: HotelPackage, permission: 'hotel.manage', modes: ['HOTEL'], sort: 'name' },
  'ticket-types': { model: TicketType, permission: 'tickets.manage', modes: ['TICKETS'], sort: 'name' },
  'buffet-packages': { model: BuffetPackage, permission: 'buffet.manage', modes: tableBranchModes, sort: 'name' },
} as const;

type DisplayEntry = {
  _id: Types.ObjectId;
  categoryId?: Types.ObjectId | null;
  category?: string;
  displayOrder?: { group: string; position: number } | null;
};

export async function moveServiceDisplayItem(scope: Scope, actorId: string, kind: Kind, rawId: string, direction: 'up' | 'down',
  session: ClientSession) {
  const { model, sort } = serviceDisplayRules[kind];
  const collection = model.collection;
  const rows = await collection.find<DisplayEntry>(scope, {
    projection: { _id: 1, categoryId: 1, category: 1, displayOrder: 1 }, sort: { [sort]: 1, _id: 1 }, session,
  }).toArray();
  const id = mongoId(rawId);
  const current = found(rows.find(item => item._id.equals(id)), 'Không tìm thấy mục cần sắp xếp.');
  const categories = await orderedCategories(scope.tenantId, session);
  const normalize = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase('vi');
  const categoryNames = new Map(categories.map(category => [normalize(category.name), String(category._id)]));
  const categoryIds = new Set(categories.map(category => String(category._id)));
  function groupKey(item: DisplayEntry) {
    if (item.categoryId) {
      const key = String(item.categoryId);
      return categoryIds.has(key) ? key : 'uncategorized';
    }
    if (kind === 'hotel-rooms' && item.categoryId === undefined && item.category) {
      const name = normalize(item.category);
      return categoryNames.get(name) ?? `name:${name}`;
    }
    return 'uncategorized';
  }
  const group = groupKey(current);
  const rank = (item: DisplayEntry) => item.displayOrder?.group === group ? item.displayOrder.position : Number.MAX_SAFE_INTEGER;
  const items = rows.filter(item => groupKey(item) === group).sort((a, b) => rank(a) - rank(b));
  const index = items.findIndex(item => item._id.equals(id));
  const neighbor = index + (direction === 'up' ? -1 : 1);
  if (!items[neighbor]) return { moved: false };
  [items[index], items[neighbor]] = [items[neighbor], items[index]];
  await collection.bulkWrite(items.flatMap((item, position) => rank(item) === position ? [] : [{
    updateOne: { filter: { ...scope, _id: item._id }, update: { $set: { displayOrder: { group, position } } } },
  }]), { session });
  await logChange(scope, actorId, 'SERVICE_DISPLAY_REORDER', id, session, { kind, direction });
  return { moved: true };
}
