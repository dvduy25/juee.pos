import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type InferSchemaType, type QueryFilter } from 'mongoose';
import { logChange, type Scope } from '../middleware/business-access';
import { found, localFilter } from '../utils/db';
import { BranchProductPrice, BranchProductStock, DishRecipe, Product, ProductVariant, UnavailableProduct, WarehouseItem } from '../models';
import { buffetMenuFilter } from './buffet';
import { availableStock } from './stock-lots';
import { facilityToday } from './membership-plans';
import { productImagePath, type readProductImage } from './product-image';
import { retailProductPrice } from './retail';
import { orderedCategories } from './categories';
import { internalBarcode, readInternalBarcode, warehouseItemForInternalBarcode, withWarehouseBarcode } from './item-barcode';

const unrankedPosition = Number.MAX_SAFE_INTEGER;

function catalogPosition(scope: Scope, type: 'FOOD' | 'RETAIL') {
  return type === 'FOOD' ? 'menuPosition' : `retailPositions.${scope.branchId}`;
}

export function productTypeFilter(type: 'RETAIL' | 'FOOD') {
  // Older catalogs have no productType and are available in both modes.
  return { productType: { $in: [type, 'BOTH', null] as const } };
}

export function productBranchFilter(scope: Scope, localRetail = false) {
  if (localRetail) return { tenantId: scope.tenantId, retailBranchId: scope.branchId, warehouseItemId: { $ne: null } };
  return { tenantId: scope.tenantId, retailBranchId: { $in: [null, scope.branchId] } };
}

export const warehouseListingStatuses = ['UNLISTED', 'LISTED', 'ARCHIVED'] as const;
export const warehouseListingPageSize = 50;

export async function warehouseListingItems(scope: Scope, { q, status, page }: {
  q?: string; status?: typeof warehouseListingStatuses[number]; page?: number;
}) {
  const search = q ? localFilter(q) : undefined;
  const warehouseId = q ? await warehouseItemForInternalBarcode(scope, q) : undefined;
  const internalMatch = warehouseId ? [{ _id: warehouseId }] : [];
  const pagination = page === undefined ? [] : [{ $skip: (page - 1) * warehouseListingPageSize }, { $limit: warehouseListingPageSize + 1 }];
  const items = await WarehouseItem.aggregate<{ _id: Types.ObjectId }>([
    { $match: { ...scope, ...(search && { $or: [{ name: search }, { code: search }, { barcode: search }, ...internalMatch] }) } },
    { $sort: { name: 1, _id: 1 } },
    ...(!status ? pagination : []),
    { $project: { name: 1, code: 1, barcode: 1, onHand: 1, unit: 1, size: 1 } },
    { $lookup: { from: Product.collection.name, localField: '_id', foreignField: 'warehouseItemId', as: 'listings',
      pipeline: [{ $match: { tenantId: scope.tenantId, warehouseItemId: { $type: 'objectId' } } }, { $project: { status: 1 } }] } },
    { $set: { listingStatus: { $cond: [
      { $eq: [{ $size: '$listings' }, 0] }, 'UNLISTED',
      { $cond: [{ $eq: [{ $arrayElemAt: ['$listings.status', 0] }, 'ARCHIVED'] }, 'ARCHIVED', 'LISTED'] },
    ] } } },
    ...(status ? [{ $match: { listingStatus: status } }, ...pagination] : []),
    { $unset: 'listings' },
  ]);
  return items.map(withWarehouseBarcode);
}

export async function moveCatalogItem(scope: Scope, actorId: string, id: string, direction: 'up' | 'down',
  type: 'FOOD' | 'RETAIL', localRetail: boolean, session: ClientSession) {
  const filter = { ...productBranchFilter(scope, localRetail), ...productTypeFilter(type),
    ...(type === 'FOOD' && { warehouseItemId: null }), status: 'ACTIVE' as const };
  const item = found(await Product.findOne({ ...filter, _id: id }).select('categoryId').session(session).lean(), 'Không tìm thấy mặt hàng đang bán.');
  const positionKey = catalogPosition(scope, type);
  const group = await Product.find({ ...filter, categoryId: item.categoryId ?? null }).select(type === 'FOOD' ? '_id +menuPosition' : '_id +retailPositions')
    .sort('name _id').session(session).lean();
  const rank = (row: typeof group[number]) => (type === 'FOOD' ? row.menuPosition : row.retailPositions?.[String(scope.branchId)]) ?? unrankedPosition;
  group.sort((a, b) => rank(a) - rank(b));
  const index = group.findIndex(row => row._id.equals(item._id));
  const neighbor = index + (direction === 'up' ? -1 : 1);
  if (index < 0 || !group[neighbor]) return { moved: false };
  [group[index], group[neighbor]] = [group[neighbor], group[index]];
  await Product.bulkWrite(group.flatMap((row, position) => rank(row) === position ? [] : [{
    updateOne: { filter: { tenantId: scope.tenantId, _id: row._id }, update: { $set: { [positionKey]: position } } },
  }]), { session });
  await logChange(scope, actorId, 'PRODUCT_REORDER', item._id, session, { direction, type });
  return { moved: true };
}

export async function manualStockProducts(scope: Scope, productIds: Types.ObjectId[], session?: ClientSession) {
  const ids = productIds.length ? await BranchProductStock.distinct('productId', { ...scope, productId: { $in: productIds },
    deductStock: false }).session(session ?? null) : [];
  return new Set(ids.map(String));
}

export async function saveStockDeduction(scope: Scope, productId: Types.ObjectId, deductStock: boolean, session: ClientSession) {
  await BranchProductStock.updateOne({ ...scope, productId }, { $set: { deductStock } }, { upsert: true, session });
}

async function matchCatalogCode(scope: Scope, code: string, filter: QueryFilter<InferSchemaType<typeof Product.schema>>, useWarehouse: boolean) {
  const internal = readInternalBarcode(code);
  const sku = code.toUpperCase();
  const [stock, variants] = await Promise.all([
    useWarehouse ? WarehouseItem.find({ ...scope, $or: [{ barcode: code }, { code: sku },
      ...(internal?.type === 'K' ? [{ _id: internal.id }] : [])] }).select('barcode code').lean() : [],
    ProductVariant.find({ tenantId: scope.tenantId, $or: [{ barcode: code }, { sku },
      ...(internal?.type === 'S' ? [{ _id: internal.id }] : [])] }).select('productId barcode sku').lean(),
  ]);
  if (!stock.length && !variants.length) return;
  const products = await Product.find({ ...filter, $or: [{ warehouseItemId: { $in: stock.map(item => item._id) } },
    { _id: { $in: variants.map(item => item.productId) } }] }).select('warehouseItemId').lean();
  const visibleIds = new Set(products.map(item => String(item._id)));
  const warehouseProducts = new Map(products.map(item => [String(item.warehouseItemId), item._id]));
  const stockMatch = (matches: (item: typeof stock[number]) => boolean) => {
    const item = stock.find(row => matches(row) && warehouseProducts.has(String(row._id)));
    return item && { productId: warehouseProducts.get(String(item._id))!, variantId: undefined };
  };
  const variantMatch = (matches: (item: typeof variants[number]) => boolean) => {
    const item = variants.find(row => matches(row) && visibleIds.has(String(row.productId)));
    return item && { productId: item.productId, variantId: item._id };
  };
  return stockMatch(item => item.barcode === code) ?? variantMatch(item => item.barcode === code)
    ?? (internal?.type === 'K' ? stockMatch(item => item._id.equals(internal.id)) : undefined)
    ?? (internal?.type === 'S' ? variantMatch(item => item._id.equals(internal.id)) : undefined)
    ?? stockMatch(item => item.code === sku) ?? variantMatch(item => item.sku === sku);
}

export async function catalog(scope: Scope, opts: {
  q?: string; code?: string; categoryId?: string; productId?: string; page?: number; productType?: 'RETAIL' | 'FOOD'; includeArchived?: boolean; showCost?: boolean;
  status?: 'ACTIVE' | 'ARCHIVED'; showRecipes?: boolean; ignoreRecipeStock?: boolean; localRetail?: boolean; categoryOrder?: '1';
  showBarcodes?: boolean; menuFilter?: ReturnType<typeof buffetMenuFilter>;
} = {}) {
  const { tenantId } = scope;
  const branchProducts = productBranchFilter(scope, opts.localRetail);
  const lookup = !opts.code && opts.q && localFilter(opts.q);
  const status = opts.includeArchived ? opts.status : 'ACTIVE';
  const useWarehouse = opts.productType !== 'FOOD';
  const criteria = { ...branchProducts,
    ...(status ? { status } : {}),
    ...(opts.categoryId ? { categoryId: new Types.ObjectId(opts.categoryId) } : {}),
    ...(opts.productType ? productTypeFilter(opts.productType) : {}),
    ...(opts.menuFilter ? { $and: [opts.menuFilter] } : {}),
  };
  const scan = opts.code ? await matchCatalogCode(scope, opts.code, criteria, useWarehouse) : undefined;
  if (opts.code && !scan) return [];
  const typed = lookup && opts.showBarcodes ? readInternalBarcode(opts.q!) : undefined;
  const [matchingVariants, matchingItems] = lookup && opts.showBarcodes ? await Promise.all([
    ProductVariant.distinct('productId', { tenantId, $or: [{ sku: lookup }, { barcode: lookup },
      ...(typed?.type === 'S' ? [{ _id: typed.id }] : [])] }),
    useWarehouse ? WarehouseItem.find({ ...scope, $or: [{ code: lookup }, { barcode: lookup },
      ...(typed?.type === 'K' ? [{ _id: typed.id }] : [])] }).select('_id').lean().then(items => items.map(item => item._id)) : [],
  ]) : [[], []];
  const filter = { ...criteria, ...(scan ? { _id: scan.productId } : opts.productId ? { _id: opts.productId } : {}),
    ...(lookup ? { $or: [{ name: lookup }, { _id: { $in: matchingVariants } }, { warehouseItemId: { $in: matchingItems } }] } : {}) };
  const skip = ((opts.page ?? 1) - 1) * 50;
  const rankedCatalog = opts.categoryOrder && !scan && !opts.productId;
  const positionField = rankedCatalog && opts.productType && `$${catalogPosition(scope, opts.productType)}`;
  const categories = rankedCatalog && !opts.categoryId ? await orderedCategories(tenantId) : [];
  const categoryIds = categories.map(item => item._id);
  // Sort the full result before paging while keeping image data out of the sort.
  const ranked = positionField || categoryIds.length ? await Product.aggregate<{ _id: Types.ObjectId }>([
    { $match: filter },
    { $project: { name: 1, rank: { $indexOfArray: [categoryIds, '$categoryId'] },
      ...(positionField && { position: { $ifNull: [positionField, unrankedPosition] } }) } },
    { $set: { rank: { $cond: [{ $lt: ['$rank', 0] }, categoryIds.length, '$rank'] } } },
    { $sort: { rank: 1, ...(positionField && { position: 1 as const }), name: 1, _id: 1 } },
    { $skip: skip }, { $limit: 50 }, { $project: { _id: 1 } },
  ]) : undefined;
  const products = ranked ? await Product.find({ ...filter, _id: { $in: ranked.map(item => item._id) } }).lean() :
    await Product.find(filter).sort('name _id').skip(skip).limit(50).lean();
  if (ranked) {
    const ranks = new Map(ranked.map((item, index) => [String(item._id), index]));
    products.sort((a, b) => ranks.get(String(a._id))! - ranks.get(String(b._id))!);
  }
  const recipes = opts.productType === 'FOOD' && products.length ?
    await DishRecipe.find({ ...scope, productId: { $in: products.map(item => item._id) } }).select('productId ingredients').lean() : [];
  const recipeByProduct = new Map(recipes.map(item => [String(item.productId), item.ingredients]));
  const warehouseIds = [...products.flatMap(item => item.warehouseItemId ? [item.warehouseItemId] : []),
    ...recipes.flatMap(recipe => recipe.ingredients.map(item => item.itemId))];
  const variants = await ProductVariant.find({ tenantId, productId: { $in: products.map(item => item._id) } })
    .select(opts.showCost ? 'productId sku barcode attributes basePrice costPrice' : 'productId sku barcode attributes basePrice').sort('sku').lean();
  const [branchPrices, unavailable, warehouse, manualStock] = await Promise.all([
    BranchProductPrice.find({ ...scope, variantId: { $in: variants.map(item => item._id) } }).select('variantId price paused').lean(),
    opts.productType === 'FOOD' ? UnavailableProduct.find({ ...scope, productId: { $in: products.map(item => item._id) } }).select('productId').lean() : [],
    warehouseIds.length ? WarehouseItem.find({ ...scope, _id: { $in: warehouseIds } })
      .select('name code barcode size color unit onHand expiresOn lots').lean() : [],
    manualStockProducts(scope, products.map(item => item._id)),
  ]);
  const unavailableIds = new Set(unavailable.map(item => String(item.productId)));
  const branchSettings = new Map(branchPrices.map(item => [String(item.variantId), item]));
  const byProduct = new Map<string, (typeof variants[number] & { internalBarcode?: string; branchPrice?: number; paused?: boolean })[]>();
  for (const variant of variants) {
    const key = String(variant.productId);
    const items = byProduct.get(key) ?? [];
    const id = String(variant._id);
    const settings = branchSettings.get(id);
    items.push({ ...variant, internalBarcode: opts.showBarcodes ? internalBarcode('S', variant._id) : undefined,
      branchPrice: settings?.price ?? undefined, paused: settings?.paused === true || unavailableIds.has(key) || undefined });
    byProduct.set(key, items);
  }
  const stockById = new Map(warehouse.map(item => [String(item._id), item]));
  const today = facilityToday();
  const availableById = new Map(warehouse.map(item => [String(item._id), availableStock(item, today)]));
  return products.map(item => {
    const deductStock = !manualStock.has(String(item._id));
    const stock = stockById.get(String(item.warehouseItemId));
    const available = availableById.get(String(item.warehouseItemId)) ?? 0;
    const originalVariants = byProduct.get(String(item._id)) ?? [];
    const variants = opts.productType === 'RETAIL' && item.retailDiscountPercent ? originalVariants.map(variant => ({ ...variant,
      retailPrice: retailProductPrice(variant.branchPrice ?? variant.basePrice, item.retailDiscountPercent),
    })) : originalVariants;
    const defaultVariant = item.warehouseItemId && variants.find(variant => variant.sku === `WH-${item.warehouseItemId}`);
    const retailVariants = defaultVariant ? [defaultVariant, ...variants.filter(variant => variant !== defaultVariant)] : variants;
    const recipe = recipeByProduct.get(String(item._id));
    const recipeStatus = opts.productType !== 'FOOD' || opts.ignoreRecipeStock || !deductStock ? undefined : !recipe?.length ? (item.recipeRequired ? 'MISSING' : undefined) :
      recipe.some(line => (availableById.get(String(line.itemId)) ?? 0) < line.quantity) ? 'LOW' : undefined;
    const ingredients = opts.showRecipes ? recipe?.map(line => {
      const ingredient = stockById.get(String(line.itemId));
      return { itemId: line.itemId, quantity: line.quantity, name: ingredient?.name, unit: ingredient?.unit };
    }) : undefined;
    return { ...item, deductStock, recipeStatus, ingredients, ...(stock ? { name: stock.name, stock: available, unit: stock.unit } : {}),
      ...(opts.showBarcodes && stock && { warehouseBarcode: stock.barcode, warehouseInternalBarcode: internalBarcode('K', stock._id) }),
      ...(scan && { scannedVariantIds: scan.variantId ? [scan.variantId] : variants.map(variant => variant._id) }),
      paused: unavailableIds.has(String(item._id)) || undefined, productType: item.productType ?? 'BOTH', images: item.images ?? [],
      modifierGroups: item.modifierGroups ?? [], variants: item.warehouseItemId ? retailVariants.map(variant => ({ ...variant,
        sku: stock?.code ?? variant.sku, barcode: stock?.barcode ?? undefined,
        attributes: { size: variant.attributes?.size ?? stock?.size, color: variant.attributes?.color ?? stock?.color },
        paused: variant.paused || (!opts.ignoreRecipeStock && deductStock && available < 1000),
      })) : recipeStatus === 'MISSING' ? variants.map(variant => ({ ...variant, paused: true })) : variants };
  });
}

export async function listWarehouseProduct(scope: Scope, actorId: string,
  input: { warehouseItemId: string; price: number; description: string; size?: string; retailDiscountPercent?: number; deductStock?: boolean }, session: ClientSession,
  image?: NonNullable<ReturnType<typeof readProductImage>>) {
  const item = found(await WarehouseItem.findOne({ ...scope, _id: input.warehouseItemId }).session(session).lean(), 'Mặt hàng không thuộc kho chi nhánh.');
  if (await Product.exists({ warehouseItemId: item._id }).session(session)) {
    throw new ConflictException(`${item.name} đã có trong danh sách sản phẩm. Kiểm tra cả hàng ngừng bán.`);
  }
  const product = new Product({ tenantId: scope.tenantId, retailBranchId: scope.branchId, warehouseItemId: item._id,
    productType: 'RETAIL', name: item.name, description: input.description, categoryId: item.categoryId, retailDiscountPercent: input.retailDiscountPercent });
  if (image) {
    product.images = [productImagePath(product.id, image.version)];
    product.imageFile = image;
  }
  await product.save({ session });
  await ProductVariant.insertOne({ tenantId: scope.tenantId, productId: product._id,
    sku: `WH-${item._id}`, attributes: input.size ? { size: input.size } : undefined, basePrice: input.price, costPrice: 0 }, { session });
  if (input.deductStock === false) await saveStockDeduction(scope, product._id, false, session);
  await logChange(scope, actorId, 'PRODUCT_CREATE', product._id, session, { warehouseItemId: item._id });
  return product._id;
}

function normalizeSize(size: string | undefined | null) {
  return size?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
}

export async function saveRetailSize(scope: Scope, actorId: string, productId: string,
  input: { size: string; price: number; variantId?: string }, session: ClientSession) {
  // Both additions and edits serialize on the listing so duplicate checks hold under concurrent writes.
  const product = found(await Product.findOneAndUpdate({
    _id: productId, tenantId: scope.tenantId, retailBranchId: scope.branchId, warehouseItemId: { $ne: null },
    productType: 'RETAIL', status: 'ACTIVE',
  }, { $inc: { retailSizeRevision: 1 } }, { session }).select('warehouseItemId').lean(), 'Không tìm thấy sản phẩm bán lẻ.');
  const variantFilter = { tenantId: scope.tenantId, productId: product._id };
  const variants = await ProductVariant.find(variantFilter).select('attributes').session(session).lean();
  const existing = input.variantId ? found(variants.find(item => String(item._id) === input.variantId), 'Không tìm thấy size sản phẩm.') : undefined;
  if (!existing && variants.length >= 30) throw new ConflictException('Mỗi sản phẩm có tối đa 30 size.');
  const stock = found(await WarehouseItem.findOne({ ...scope, _id: product.warehouseItemId })
    .select('size').session(session).lean(), 'Mặt hàng không thuộc kho chi nhánh.');
  const normalized = normalizeSize(input.size);
  if (variants.some(item => String(item._id) !== input.variantId && normalizeSize(item.attributes?.size ?? stock.size) === normalized)) {
    throw new ConflictException('Size này đã có trong sản phẩm.');
  }

  if (existing) {
    await ProductVariant.updateOne({ ...variantFilter, _id: existing._id },
      { $set: { 'attributes.size': input.size, basePrice: input.price } }, { session, runValidators: true });
    const priceFilter = { ...scope, variantId: existing._id };
    await BranchProductPrice.updateOne(priceFilter, { $unset: { price: 1 } }, { session });
    await BranchProductPrice.deleteOne({ ...priceFilter, paused: { $ne: true } }, { session });
    await logChange(scope, actorId, 'VARIANT_UPDATE', existing._id, session, { size: input.size });
    return { id: existing._id };
  }

  // After a listing has its own sizes, changes to the warehouse label must not rename them.
  await ProductVariant.updateMany({ ...variantFilter, 'attributes.size': null },
    { $set: { 'attributes.size': stock.size ?? '' } }, { session });
  const id = new Types.ObjectId();
  await new ProductVariant({ ...variantFilter, _id: id, sku: `SIZE-${id.toHexString().toUpperCase()}`,
    attributes: { size: input.size }, basePrice: input.price, costPrice: 0 }).save({ session });
  await logChange(scope, actorId, 'VARIANT_CREATE', id, session, { size: input.size });
  return { id };
}
