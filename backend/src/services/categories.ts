import type { ClientSession, Types } from 'mongoose';
import { logChange, type Scope } from '../middleware/business-access';
import { Category } from '../models';
import { found } from '../utils/db';

export function categoryFields(name: string) {
  return { name, slug: name.toLowerCase().normalize('NFKC').replace(/\s+/g, '-') };
}

export async function createCategory(scope: Scope, actorId: string, name: string, session: ClientSession) {
  const last = await Category.findOne({ tenantId: scope.tenantId, position: { $gte: 0 } })
    .sort('-position').select('position').session(session).lean();
  const position = last?.position == null ? undefined : last.position + 1;
  const item = await Category.insertOne({ tenantId: scope.tenantId, ...categoryFields(name), position }, { session });
  await logChange(scope, actorId, 'CATEGORY_CREATE', item._id, session);
  return item.toObject();
}

export async function orderedCategories(tenantId: Types.ObjectId, session?: ClientSession) {
  const categories = await Category.find({ tenantId }).sort('name _id').session(session ?? null).lean();
  const last = Number.MAX_SAFE_INTEGER;
  return categories.sort((a, b) => (a.position ?? last) - (b.position ?? last));
}

export async function validateCategory(tenantId: Types.ObjectId, categoryId: string | null | undefined, session: ClientSession) {
  if (categoryId) found(await Category.exists({ _id: categoryId, tenantId }).session(session), 'Danh mục không tồn tại.');
}
