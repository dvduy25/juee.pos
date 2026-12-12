import { PayloadTooLargeException } from '@nestjs/common';
import mongoose from 'mongoose';
import {
  Branch, BranchProductPrice, Category, Product, ProductVariant, RetailPromotion, Tenant, WarehouseItem, serviceCounterModes,
} from '../models';
import { internalBarcode } from './item-barcode';
import { manualStockProducts, productBranchFilter, productTypeFilter } from './catalog';
import { authorizeRetailScope, ownedRetailScopes, type SyncScope } from './desktop-retail-sync';
import { retailProductPrice } from './retail';
import { stockLots } from './stock-lots';
import { found } from '../utils/db';

const maxRows = 15_000;

export async function androidRetailBranches(ownerId: string) {
  const scopes = await ownedRetailScopes(ownerId);
  const [tenants, branches] = await Promise.all([
    Tenant.find({ _id: { $in: scopes.map(scope => scope.tenantId) } }).select('name').lean(),
    Branch.find({ _id: { $in: scopes.map(scope => scope.branchId) } }).select('name').lean(),
  ]);
  const stores = new Map(tenants.map(row => [String(row._id), row.name]));
  const labels = new Map(branches.map(row => [String(row._id), row.name]));
  return scopes.filter(scope => stores.has(scope.tenantId) && labels.has(scope.branchId)).map(scope => ({
    ...scope, store: stores.get(scope.tenantId)!, branch: labels.get(scope.branchId)!,
  }));
}

export async function androidRetailCatalog(ownerId: string, ids: SyncScope) {
  const session = mongoose.connection.getClient().startSession({ snapshot: true });
  try {
    const scope = await authorizeRetailScope(ownerId, ids, session, false);
    const branch = found(await Branch.findOne({ _id: scope.branchId, tenantId: scope.tenantId })
      .select('name mode retailTaxBps').session(session).lean());
    const tenant = found(await Tenant.findById(scope.tenantId).select('name').session(session).lean());
    const products = await Product.find({ ...productBranchFilter(scope, serviceCounterModes.includes(branch.mode)),
      ...productTypeFilter('RETAIL'), status: 'ACTIVE',
    }).select('name categoryId warehouseItemId retailDiscountPercent modifierGroups').limit(maxRows + 1).session(session).lean();
    if (products.length > maxRows) throw new PayloadTooLargeException('Danh mục quá lớn để lưu offline trên Android.');
    const productIds = products.map(item => item._id);
    const variants = await ProductVariant.find({ tenantId: scope.tenantId, productId: { $in: productIds } })
      .select('productId sku barcode attributes basePrice costPrice').limit(maxRows + 1).session(session).lean();
    if (variants.length > maxRows) throw new PayloadTooLargeException('Danh mục quá lớn để lưu offline trên Android.');
    const adjustments = await BranchProductPrice.find({ ...scope, variantId: { $in: variants.map(item => item._id) } })
      .select('variantId price paused').session(session).lean();
    const warehouse = await WarehouseItem.find({ ...scope, _id: { $in: products.flatMap(item => item.warehouseItemId ? [item.warehouseItemId] : []) } })
      .select('name unit code barcode size color onHand lots expiresOn priorityExpiry unitCost').session(session).lean();
    const categories = await Category.find({ tenantId: scope.tenantId, _id: { $in: products.flatMap(item => item.categoryId ? [item.categoryId] : []) } })
      .select('name position').session(session).lean();
    const manual = await manualStockProducts(scope, productIds, session);
    const promotions = await RetailPromotion.find({ ...scope, enabled: true, endsAt: { $gt: new Date() } })
      .select('code name kind value minimum startsAt endsAt productIds').limit(maxRows + 1).session(session).lean();
    if (promotions.length > maxRows) throw new PayloadTooLargeException('Danh sách khuyến mãi quá lớn để lưu offline.');

    const byProduct = new Map(products.map(item => [String(item._id), item]));
    const byStock = new Map(warehouse.map(item => [String(item._id), item]));
    const byVariant = new Map(adjustments.map(item => [String(item.variantId), item]));
    const byCategory = new Map(categories.map(item => [String(item._id), item]));
    const items = variants.flatMap(variant => {
      const product = byProduct.get(String(variant.productId));
      const override = byVariant.get(String(variant._id));
      if (override?.paused || !product) return [];
      const stock = byStock.get(String(product.warehouseItemId));
      if (product.warehouseItemId && !stock) return [];
      const category = byCategory.get(String(product.categoryId));
      const size = variant.attributes?.size ?? stock?.size;
      const name = stock?.name ?? product.name;
      return [{
        id: String(variant._id), productId: String(product._id), sku: stock?.code ?? variant.sku,
        barcode: variant.barcode ?? stock?.barcode, stockBarcode: stock?.barcode,
        internalBarcode: internalBarcode('S', variant._id),
        stockInternalBarcode: stock ? internalBarcode('K', stock._id) : undefined,
        name: size ? name + ' · ' + size : name, category: category?.name, position: category?.position,
        price: retailProductPrice(override?.price ?? variant.basePrice, product.retailDiscountPercent),
        unitCost: stock?.unitCost ?? (variant.costPrice > 0 ? variant.costPrice : undefined),
        stockId: stock && !manual.has(String(product._id)) ? String(stock._id) : undefined,
        groups: (product.modifierGroups ?? []).map(group => ({
          name: group.name, min: group.minSelect ?? 0, max: group.maxSelect ?? 0,
          options: group.options.map(option => ({ name: option.name, additionalPrice: option.additionalPrice })),
        })),
      }];
    });
    items.sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id));
    const data = {
      scope: ids, store: tenant.name, branch: branch.name, taxBps: branch.retailTaxBps ?? 0, savedAt: new Date().toISOString(), items,
      stock: warehouse.map(item => ({ id: String(item._id), priorityExpiry: item.priorityExpiry, lots: stockLots(item) })),
      promotions: promotions.map(promo => ({ id: String(promo._id), code: promo.code, name: promo.name, kind: promo.kind, value: promo.value,
        minimum: promo.minimum, startsAt: promo.startsAt, endsAt: promo.endsAt, productIds: promo.productIds?.map(String) })),
    };
    if (Buffer.byteLength(JSON.stringify(data)) > 12 * 1024 * 1024) {
      throw new PayloadTooLargeException('Danh mục và tồn kho quá lớn để lưu offline trên Android.');
    }
    return data;
  } finally {
    await session.endSession();
  }
}
