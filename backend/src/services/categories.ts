import type { ClientSession, Types } from 'mongoose';
import { Category } from '../models';
import { found } from '../utils/db';

export async function orderedCategories(tenantId: Types.ObjectId, session?: ClientSession) {
  const categories = await Category.find({ tenantId }).sort('name _id').session(session ?? null).lean();
  const last = Number.MAX_SAFE_INTEGER;
  return categories.sort((a, b) => (a.position ?? last) - (b.position ?? last));
}

export async function validateCategory(tenantId: Types.ObjectId, categoryId: string | null | undefined, session: ClientSession) {
  if (categoryId) found(await Category.exists({ _id: categoryId, tenantId }).session(session), 'Danh mục không tồn tại.');
}
