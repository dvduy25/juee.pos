import { BadRequestException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import type { Scope } from '../middleware/business-access';
import { Product, ProductVariant } from '../models';

type BarcodeType = 'K' | 'S';

export function internalBarcode(type: BarcodeType, id: Types.ObjectId) {
  return `JUEE-${type}-${id.toHexString().toUpperCase()}`;
}

export function readInternalBarcode(code: string) {
  const match = /^JUEE-([KS])-([A-F0-9]{24})$/i.exec(code);
  return match && { type: match[1].toUpperCase(), id: new Types.ObjectId(match[2]) };
}

export function assertCustomBarcode(code?: string | null, previous?: string | null) {
  if (code && code !== previous && readInternalBarcode(code)) {
    throw new BadRequestException('Mã này dành cho tem do JUEE tự cấp. Hãy nhập mã trên bao bì sản phẩm.');
  }
}

export async function warehouseItemForInternalBarcode(scope: Scope, code: string, session?: ClientSession) {
  const internal = readInternalBarcode(code);
  if (!internal) return;
  if (internal.type === 'K') return internal.id;
  const variant = await ProductVariant.findOne({ _id: internal.id, tenantId: scope.tenantId }).select('productId').session(session ?? null).lean();
  if (!variant) return;
  const product = await Product.findOne({ _id: variant.productId, tenantId: scope.tenantId,
    retailBranchId: scope.branchId, warehouseItemId: { $type: 'objectId' } }).select('warehouseItemId').session(session ?? null).lean();
  return product?.warehouseItemId;
}

export function withWarehouseBarcode<T extends { _id: Types.ObjectId }>(item: T) {
  return { ...item, internalBarcode: internalBarcode('K', item._id) };
}
