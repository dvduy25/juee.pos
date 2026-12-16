import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, Headers, Param, Patch, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { Request } from 'express';
import { z } from 'zod';
import { verifyOrigin } from '../middleware/auth';
import { access, assertRestaurantMode, logChange, requireSharedCatalog } from '../middleware/business-access';
import { found, isDuplicate } from '../utils/db';
import { label, objectId, read, vnd } from '../validators/common';
import { pageSchema } from '../validators/sales';
import { transaction } from '../config/db';
import { BranchProductPrice, BuffetPackage, Category, DishRecipe, HotelPackage, HotelRoom, MemberPlan, Product, ProductVariant, TableSession, TicketType, UnavailableProduct, WarehouseItem, retailBranchModes, serviceCounterModes, tableBranchModes, type BranchMode } from '../models';

import { scopedRoute } from '../routes/branch';
import { catalog, listWarehouseProduct, moveCatalogItem, productBranchFilter, productTypeFilter, saveRetailSize, saveStockDeduction,
  warehouseListingItems, warehouseListingPageSize, warehouseListingStatuses } from '../services/catalog';
import { dishRecipeInput, saveDishRecipe } from '../services/dish-recipes';
import { buffetMenuFilter } from '../services/buffet';
import { idempotent } from '../services/sales';
import { optimizeProductImage, productImageLimits, productImagePath, readProductImage } from '../services/product-image';
import { categoryFields, createCategory, orderedCategories, validateCategory } from '../services/categories';
import { moveServiceDisplayItem, serviceDisplayKinds, serviceDisplayRules } from '../services/service-display-order';
import { assertCustomBarcode, internalBarcode } from '../services/item-barcode';

const variantSchema = z.object({
  sku: z.string().trim().min(1).max(80).transform(value => value.toUpperCase()).optional(),
  barcode: z.string().trim().min(1).max(80).optional(),
  attributes: z.object({ size: label.optional(), color: label.optional() }).strict().optional(),
  basePrice: vnd, costPrice: vnd.default(0),
}).strict();
const categoryInput = z.object({ name: label }).strict();
const retailDiscountPercent = z.number().int().min(0).max(100).optional();
const productSchema = z.object({
  name: label, description: z.string().trim().max(2000).optional(),
  images: z.array(z.string().url().refine(value => /^https?:\/\//i.test(value))).max(8).default([]),
  categoryId: objectId.optional(), productType: z.enum(['RETAIL', 'FOOD', 'BOTH']).default('BOTH'),
  buffetExtra: z.boolean().optional(),
  retailDiscountPercent,
  modifierGroups: z.array(z.object({
    name: label, minSelect: z.number().int().min(0).max(10), maxSelect: z.number().int().min(1).max(10),
    options: z.array(z.object({ name: label, additionalPrice: vnd }).strict()).min(1).max(30),
  }).strict().refine(group => group.minSelect <= group.maxSelect && group.maxSelect <= group.options.length)).max(10).default([]),
}).strict();
type ProductInput = z.output<typeof productSchema>;
const retailListing = z.object({ description: z.string().trim().max(2000), price: vnd, retailDiscountPercent,
  deductStock: z.boolean().optional(), removeImage: z.literal(true).optional() }).strict();
const bulkListingInput = z.object({
  items: z.array(z.object({ warehouseItemId: objectId, price: vnd }).strict()).min(1).max(50)
    .refine(items => new Set(items.map(item => item.warehouseItemId)).size === items.length, 'Mỗi mặt hàng chỉ được chọn một lần.'),
  deductStock: z.boolean().optional(),
}).strict();

const retailSize = z.object({ size: label, price: vnd }).strict();

function variantSku(sku: string | undefined, mode: BranchMode, type?: string | null) {
  if (sku) return sku;
  if (!tableBranchModes.includes(mode) || type === 'RETAIL') throw new BadRequestException('Hãy nhập SKU cho sản phẩm bán lẻ.');
  return `FOOD-${randomUUID().toUpperCase()}`;
}

function productBody(req: Request, body: unknown) {
  if (!req.is('multipart/form-data')) return body;
  const { product } = read(z.object({ product: z.string() }).strict(), body);
  try {
    return JSON.parse(product) as unknown;
  } catch {
    throw new BadRequestException('Thông tin sản phẩm không hợp lệ.');
  }
}

function assertRetailListingMode(mode: BranchMode) {
  if (!retailBranchModes.includes(mode)) throw new ConflictException('Chỉ đăng bán hàng kho tại quầy bán lẻ.');
}

@Controller(scopedRoute)
export class CatalogController {
  private async uploadImage(req: Request, params: { tenantId: string; branchId: string },
    permission: 'products.write' | 'catalog.branch-write', file?: { buffer: Buffer }) {
    const image = readProductImage(file);
    if (!image) return undefined;
    await access(req, params.tenantId, params.branchId, permission);
    return optimizeProductImage(image);
  }

  @Get('categories')
  async categories(@Req() req: Request, @Param() params: { tenantId: string; branchId: string }) {
    const { scope } = await access(req, params.tenantId, params.branchId, 'catalog.read');
    return orderedCategories(scope.tenantId);
  }

  @Post('categories')
  async category(@Req() req: Request, @Param() params: { tenantId: string; branchId: string }, @Body() body: unknown) {
    const { name } = read(categoryInput, body);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      return createCategory(scope, actorId, name, session);
    }).catch(error => {
      if (isDuplicate(error)) throw new ConflictException('Tên danh mục đã được sử dụng.');
      throw error;
    });
  }

  @Patch('categories/:id/order')
  async moveCategory(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const id = read(objectId, params.id);
    const { neighborId, direction } = read(z.object({ neighborId: objectId, direction: z.enum(['up', 'down']) }).strict(), body);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      const items = await orderedCategories(scope.tenantId, session);
      const index = items.findIndex(item => item._id.equals(id));
      const neighbor = items.findIndex(item => item._id.equals(neighborId));
      if (index < 0 || neighbor < 0) found(null, 'Danh mục không tồn tại.');
      const step = direction === 'up' ? -1 : 1;
      if (neighbor === index - step) return { ok: true };
      if (neighbor !== index + step) throw new ConflictException('Thứ tự danh mục đã thay đổi. Hãy tải lại rồi thử lại.');
      const moved = items[index];
      items[index] = items[neighbor];
      items[neighbor] = moved;
      await Category.bulkWrite(items.flatMap((item, position) => item.position === position ? [] : [{
        updateOne: { filter: { _id: item._id, tenantId: scope.tenantId }, update: { $set: { position } } },
      }]), { session });
      await logChange(scope, actorId, 'CATEGORY_REORDER', moved._id, session, { neighborId });
      return { ok: true };
    });
  }

  @Patch('categories/:id')
  async updateCategory(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const id = read(objectId, params.id);
    const fields = categoryFields(read(categoryInput, body).name);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      const item = found(await Category.findOneAndUpdate({ _id: id, tenantId: scope.tenantId }, { $set: fields },
        { session, returnDocument: 'after', runValidators: true }).lean(), 'Danh mục không tồn tại.');
      await logChange(scope, actorId, 'CATEGORY_UPDATE', item._id, session);
      return item;
    }).catch(error => {
      if (isDuplicate(error)) throw new ConflictException('Tên danh mục đã được sử dụng.');
      throw error;
    });
  }

  @Delete('categories/:id')
  async deleteCategory(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }) {
    const id = read(objectId, params.id);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      const item = found(await Category.findOneAndDelete({ _id: id, tenantId: scope.tenantId }, { session }).lean(), 'Danh mục không tồn tại.');
      const result = await Product.updateMany({ tenantId: scope.tenantId, categoryId: item._id },
        { $unset: { categoryId: 1, menuPosition: 1, retailPositions: 1 } }, { session });
      await WarehouseItem.updateMany({ tenantId: scope.tenantId, categoryId: item._id },
        { $unset: { categoryId: 1 }, $inc: { revision: 1 } }, { session });
      const filter = { tenantId: scope.tenantId, categoryId: item._id };
      const clearCategory = { $unset: { categoryId: 1 } };
      await BuffetPackage.updateMany(filter, clearCategory, { session });
      await HotelPackage.updateMany(filter, clearCategory, { session });
      await HotelRoom.updateMany(filter, clearCategory, { session });
      await MemberPlan.updateMany(filter, clearCategory, { session });
      await TicketType.updateMany(filter, clearCategory, { session });
      await logChange(scope, actorId, 'CATEGORY_DELETE', item._id, session, { productsDetached: result.modifiedCount });
      return { ok: true };
    });
  }

  @Get('products')
  async products(@Req() req: Request, @Param() params: { tenantId: string; branchId: string }, @Query() query: unknown) {
    const { scope, membership, branch } = await access(req, params.tenantId, params.branchId, 'catalog.read');
    const input = read(z.object({ q: z.string().trim().max(100).optional(), code: z.string().trim().min(1).max(80).optional(), categoryId: objectId.optional(),
      page: z.coerce.number().int().min(1).max(10000).optional(), archived: z.enum(['yes']).optional(), categoryOrder: z.literal('1').optional(),
      status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), productType: z.enum(['RETAIL', 'FOOD']).optional(),
      tableSessionId: objectId.optional(), buffetSection: z.enum(['included', 'extra']).default('included') }), query);
    const showCost = ['OWNER', 'MANAGER', 'INVENTORY', 'ACCOUNTANT'].includes(membership.role);
    const localRetail = serviceCounterModes.includes(branch.mode);
    if (localRetail && (input.productType === 'FOOD' || input.tableSessionId)) {
      throw new ConflictException('Chi nhánh này bán hàng hóa tại quầy.');
    }
    const service = input.productType === 'FOOD' && input.tableSessionId ? await TableSession.findOne({ ...scope, _id: input.tableSessionId, status: 'OPEN' })
      .select('buffet buffetProductIds').lean() : undefined;
    return catalog(scope, { ...input, localRetail, showCost, showBarcodes: true, showRecipes: membership.role === 'OWNER' || membership.role === 'MANAGER',
      includeArchived: showCost && input.archived === 'yes', menuFilter: buffetMenuFilter(service, input.buffetSection),
      ignoreRecipeStock: !!service?.buffet && input.buffetSection === 'included' });
  }

  @Get('products/:id')
  async product(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string },
    @Query('productType') rawType?: string) {
    const { scope, membership, branch } = await access(req, params.tenantId, params.branchId, 'catalog.read');
    const showCost = ['OWNER', 'MANAGER', 'INVENTORY', 'ACCOUNTANT'].includes(membership.role);
    const productType = read(z.enum(['FOOD', 'RETAIL']).optional(), rawType);
    return found((await catalog(scope, { productId: read(objectId, params.id), productType,
      localRetail: serviceCounterModes.includes(branch.mode), showCost, showBarcodes: true, includeArchived: showCost,
      showRecipes: membership.role === 'OWNER' || membership.role === 'MANAGER' }))[0]);
  }

  @Post('products')
  @UseInterceptors(FileInterceptor('image', { limits: productImageLimits }))
  async create(@Req() req: Request, @Param() params: { tenantId: string; branchId: string }, @Body() body: unknown,
    @UploadedFile() file?: { buffer: Buffer }) {
    const { variants, ingredients, deductStock, ...input } = read(productSchema.extend({ variants: z.array(variantSchema).min(1).max(30),
      ingredients: dishRecipeInput.optional(), deductStock: z.boolean().optional() }), productBody(req, body));
    for (const variant of variants) assertCustomBarcode(variant.barcode);
    const imageFile = await this.uploadImage(req, params, 'products.write', file);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      if (serviceCounterModes.includes(branch.mode)) {
        throw new ConflictException('Hãy tạo mặt hàng trong kho chi nhánh rồi đăng bán tại quầy.');
      }
      const recipeRequired = tableBranchModes.includes(branch.mode) && input.productType !== 'RETAIL';
      if (recipeRequired && deductStock !== false && !ingredients) throw new ConflictException('Hãy nhập định lượng nguyên liệu cho món mới.');
      if (!recipeRequired && ingredients) throw new ConflictException('Định lượng chỉ áp dụng cho món trong thực đơn.');
      if (!recipeRequired && deductStock !== undefined) throw new ConflictException('Chỉ cài trừ kho cho món ăn hoặc sản phẩm liên kết kho.');
      await validateCategory(scope.tenantId, input.categoryId, session);
      const product = new Product({ tenantId: scope.tenantId, ...input, recipeRequired: recipeRequired || undefined });
      if (imageFile) {
        product.images = [productImagePath(product.id, imageFile.version), ...input.images].slice(0, 8);
        product.imageFile = imageFile;
      }
      await product.save({ session });
      if (ingredients) await saveDishRecipe(scope, product._id, ingredients, session);
      if (deductStock === false) await saveStockDeduction(scope, product._id, false, session);
      const items = await ProductVariant.insertMany(variants.map(variant => ({ tenantId: scope.tenantId, productId: product._id,
        ...variant, sku: variantSku(variant.sku, branch.mode, input.productType) })), { session });
      await logChange(scope, actorId, 'PRODUCT_CREATE', product._id, session);
      return { ...product.toObject({ useProjection: true }), deductStock: deductStock !== false,
        variants: items.map(item => ({ ...item.toObject({ flattenMaps: true }), internalBarcode: internalBarcode('S', item._id) })) };
    });
  }

  @Patch('products/:id/recipe')
  async recipe(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const id = read(objectId, params.id);
    const { ingredients } = read(z.object({ ingredients: dishRecipeInput }).strict(), body);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      if (!tableBranchModes.includes(branch.mode)) throw new ConflictException('Định lượng chỉ áp dụng tại chi nhánh phục vụ món.');
      const product = found(await Product.exists({ ...productBranchFilter(scope), ...productTypeFilter('FOOD'),
        warehouseItemId: null, _id: id }).session(session), 'Không tìm thấy món.');
      await saveDishRecipe(scope, product._id, ingredients, session);
      await logChange(scope, actorId, 'DISH_RECIPE_UPDATE', product._id, session);
      return { id };
    });
  }

  @Patch('products/:id/stock-deduction')
  async stockDeduction(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const productId = read(objectId, params.id);
    const { deductStock } = read(z.object({ deductStock: z.boolean() }).strict(), body);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      const product = found(await Product.findOne({ ...productBranchFilter(scope, serviceCounterModes.includes(branch.mode)),
        _id: productId }).select('productType warehouseItemId').session(session).lean());
      if (!product.warehouseItemId) {
        if (!tableBranchModes.includes(branch.mode) || product.productType === 'RETAIL') {
          throw new ConflictException('Chỉ cài trừ kho cho món ăn hoặc sản phẩm liên kết kho.');
        }
        if (deductStock && !await DishRecipe.exists({ ...scope, productId, 'ingredients.0': { $exists: true } }).session(session)) {
          throw new ConflictException('Hãy lưu định lượng nguyên liệu tại chi nhánh trước khi bật tự động trừ kho.');
        }
      }
      await saveStockDeduction(scope, product._id, deductStock, session);
      await logChange(scope, actorId, 'BRANCH_STOCK_DEDUCTION_SET', product._id, session, { deductStock });
      return { deductStock };
    });
  }

  @Get('retail-products/warehouse')
  async warehouseListings(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }, @Query() query: unknown) {
    const { scope, branch } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write');
    assertRetailListingMode(branch.mode);
    const filters = read(z.object({ page: pageSchema, q: z.string().trim().max(120).optional(),
      status: z.enum(warehouseListingStatuses).optional() }).strict(), query);
    const items = await warehouseListingItems(scope, filters);
    return { items: items.slice(0, warehouseListingPageSize), hasMore: items.length > warehouseListingPageSize };
  }

  @Get('retail-products/warehouse/unlisted')
  async unlistedWarehouseProducts(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }) {
    const { scope, branch } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write');
    assertRetailListingMode(branch.mode);
    return warehouseListingItems(scope, { status: 'UNLISTED' });
  }

  @Post('retail-products/bulk')
  async listWarehouseProducts(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }, @Body() body: unknown,
    @Headers('idempotency-key') key?: string) {
    verifyOrigin(req);
    const { items, deductStock } = read(bulkListingInput, body);
    const { scope, branch, actorId } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write');
    assertRetailListingMode(branch.mode);
    return idempotent(scope, 'RETAIL_LIST_BULK', key, { actorId, items, deductStock }, async session => {
      const current = await access(req, route.tenantId, route.branchId, 'catalog.branch-write', session);
      assertRetailListingMode(current.branch.mode);
      for (const item of items) await listWarehouseProduct(scope, actorId, { ...item, description: '', deductStock }, session);
      return { count: items.length };
    }).catch(error => {
      if (isDuplicate(error)) throw new ConflictException('Một mặt hàng đã được đăng bán. Hãy kiểm tra lại danh sách đã chọn.');
      throw error;
    });
  }

  @Post('retail-products')
  @UseInterceptors(FileInterceptor('image', { limits: productImageLimits }))
  async listWarehouseProduct(@Req() req: Request, @Param() params: { tenantId: string; branchId: string }, @Body() body: unknown,
    @UploadedFile() file?: { buffer: Buffer }, @Headers('idempotency-key') key?: string) {
    const input = read(retailListing.extend({ warehouseItemId: objectId, size: label.optional() }), productBody(req, body));
    const image = await this.uploadImage(req, params, 'catalog.branch-write', file);
    const save = async (session: ClientSession) => {
      const { scope, branch, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      assertRetailListingMode(branch.mode);
      const productId = await listWarehouseProduct(scope, actorId, input, session, image);
      return { _id: productId };
    };
    const request = async () => {
      if (!key) return transaction(save);
      const { scope, branch, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write');
      assertRetailListingMode(branch.mode);
      const imageHash = file && createHash('sha256').update(file.buffer).digest('hex');
      return idempotent(scope, 'RETAIL_LIST', key, { actorId, input, imageHash }, save);
    };
    return request().catch(error => {
      if (isDuplicate(error)) throw new ConflictException('Mặt hàng đã có trong danh sách sản phẩm.');
      throw error;
    });
  }

  @Patch('retail-products/:id')
  @UseInterceptors(FileInterceptor('image', { limits: productImageLimits }))
  async editWarehouseProduct(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string },
    @Body() body: unknown, @UploadedFile() file?: { buffer: Buffer }) {
    const id = read(objectId, params.id);
    const input = read(retailListing, productBody(req, body));
    const image = await this.uploadImage(req, params, 'catalog.branch-write', file);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      const product = found(await Product.findOne({ tenantId: scope.tenantId, retailBranchId: scope.branchId, _id: id }).session(session));
      product.description = input.description;
      if (input.retailDiscountPercent !== undefined) product.retailDiscountPercent = input.retailDiscountPercent;
      if (image || input.removeImage) {
        product.images = image ? [productImagePath(id, image.version)] : [];
        product.imageFile = image;
      }
      await product.save({ session });
      const variants = { tenantId: scope.tenantId, productId: product._id };
      const variant = found(await ProductVariant.findOne({ ...variants, sku: `WH-${product.warehouseItemId}` }).session(session) ??
        await ProductVariant.findOne(variants).sort('_id').session(session));
      variant.basePrice = input.price;
      await variant.save({ session });
      if (input.deductStock !== undefined) await saveStockDeduction(scope, product._id, input.deductStock, session);
      await logChange(scope, actorId, 'PRODUCT_UPDATE', product._id, session,
        input.deductStock === undefined ? undefined : { deductStock: input.deductStock });
      return { _id: product._id };
    });
  }

  @Post('retail-products/:id/sizes')
  async addRetailSize(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string },
    @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    verifyOrigin(req);
    const productId = read(objectId, params.id);
    const input = read(retailSize, body);
    const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write');
    return idempotent(scope, 'RETAIL_SIZE_CREATE', key, { actorId, productId, input }, async session => {
      await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      return saveRetailSize(scope, actorId, productId, input, session);
    });
  }

  @Patch('retail-products/:id/sizes/:variantId')
  async updateRetailSize(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string; variantId: string },
    @Body() body: unknown) {
    verifyOrigin(req);
    const productId = read(objectId, params.id);
    const variantId = read(objectId, params.variantId);
    const input = read(retailSize, body);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      return saveRetailSize(scope, actorId, productId, { ...input, variantId }, session);
    });
  }

  @Patch('products/:id')
  @UseInterceptors(FileInterceptor('image', { limits: productImageLimits }))
  async update(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown,
    @UploadedFile() file?: { buffer: Buffer }) {
    const id = read(objectId, params.id);
    const imageFile = await this.uploadImage(req, params, 'catalog.branch-write', file);
    const { categoryId, removeImage, ...input } = read(productSchema.partial().extend({
      images: productSchema.shape.images.removeDefault().optional(), productType: productSchema.shape.productType.removeDefault().optional(),
      modifierGroups: productSchema.shape.modifierGroups.removeDefault().optional(),
      categoryId: objectId.nullable().optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), removeImage: z.literal(true).optional(),
    }).refine(value => !!imageFile || Object.keys(value).length > 0), productBody(req, body));
    return transaction(async session => {
      const { scope, actorId, membership } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      const filter = { ...productBranchFilter(scope), _id: id };
      const current = found(await Product.findOne(filter).select('images warehouseItemId retailBranchId categoryId status productType').session(session).lean());
      if (!current.retailBranchId) await requireSharedCatalog(scope.tenantId, membership, session);
      await validateCategory(scope.tenantId, categoryId, session);
      if (current.warehouseItemId && (input.name !== undefined || categoryId !== undefined || input.productType !== undefined ||
        input.modifierGroups !== undefined || input.buffetExtra !== undefined)) {
        throw new ConflictException('Đổi thông tin mặt hàng tại Kho hàng.');
      }
      const fields: Partial<ProductInput> & { status?: string; imageFile?: typeof imageFile } = { ...input, categoryId: categoryId ?? undefined };
      const unset: Record<string, 1> = {};
      if (categoryId === null) unset.categoryId = 1;
      if ((categoryId !== undefined && categoryId !== (current.categoryId?.toString() ?? null)) ||
        (input.status === 'ARCHIVED' && current.status !== 'ARCHIVED')) {
        unset.menuPosition = 1;
        unset.retailPositions = 1;
      }
      if (input.productType === 'RETAIL' && current.productType !== 'RETAIL') unset.menuPosition = 1;
      if (input.productType === 'FOOD' && current.productType !== 'FOOD') unset.retailPositions = 1;
      if (imageFile || removeImage) {
        const remaining = (input.images ?? current.images ?? []).slice(1);
        fields.images = imageFile ? [productImagePath(id, imageFile.version), ...remaining] : remaining;
      }
      if (imageFile) fields.imageFile = imageFile;
      else if (fields.images) unset.imageFile = 1;
      const product = found(await Product.findOneAndUpdate(filter, { $set: fields, $unset: unset },
        { session, returnDocument: 'after', runValidators: true }).lean());
      await logChange(scope, actorId, 'PRODUCT_UPDATE', product._id, session);
      return product;
    });
  }

  @Patch('products/:id/menu-order')
  async menuOrder(@Req() req: Request, @Param() route: { tenantId: string; branchId: string; id: string }, @Body() body: unknown,
    @Headers('idempotency-key') key?: string) {
    const id = read(objectId, route.id);
    const { direction, type } = read(z.object({ direction: z.enum(['up', 'down']), type: z.enum(['FOOD', 'RETAIL']).default('FOOD') }).strict(), body);
    const permission = type === 'FOOD' ? 'products.write' : 'catalog.branch-write';
    function assertMode(mode: BranchMode) {
      if (type === 'FOOD') assertRestaurantMode(mode);
      else if (!retailBranchModes.includes(mode)) throw new ConflictException('Chi nhánh này không có quầy bán lẻ.');
    }
    const { scope, actorId, branch } = await access(req, route.tenantId, route.branchId, permission);
    assertMode(branch.mode);
    return idempotent(scope, 'PRODUCT_REORDER', key, { actorId, id, direction, type }, async session => {
      const current = await access(req, route.tenantId, route.branchId, permission, session);
      assertMode(current.branch.mode);
      return moveCatalogItem(scope, actorId, id, direction, type, serviceCounterModes.includes(current.branch.mode), session);
    });
  }

  @Patch('service-display-order/:kind/:id')
  async serviceDisplayOrder(@Req() req: Request, @Param() route: { tenantId: string; branchId: string; kind: string; id: string },
    @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const kind = read(z.enum(serviceDisplayKinds), route.kind);
    const id = read(objectId, route.id);
    const { direction } = read(z.object({ direction: z.enum(['up', 'down']) }).strict(), body);
    const { permission } = serviceDisplayRules[kind];
    const modes: readonly BranchMode[] = serviceDisplayRules[kind].modes;
    const { scope, actorId, branch } = await access(req, route.tenantId, route.branchId, permission);
    if (!modes.includes(branch.mode)) throw new ConflictException('Mục này không thuộc mô hình của chi nhánh.');
    return idempotent(scope, 'SERVICE_DISPLAY_REORDER', key, { actorId, kind, id, direction }, async session => {
      const current = await access(req, route.tenantId, route.branchId, permission, session);
      if (!modes.includes(current.branch.mode)) throw new ConflictException('Mục này không thuộc mô hình của chi nhánh.');
      return moveServiceDisplayItem(scope, actorId, kind, id, direction, session);
    });
  }

  @Delete('products/:id')
  async archive(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }) {
    const id = read(objectId, params.id);
    return transaction(async session => {
      const { scope, actorId, membership } = await access(req, params.tenantId, params.branchId, 'catalog.branch-write', session);
      const filter = { ...productBranchFilter(scope), _id: id };
      const product = found(await Product.findOne(filter).select('status retailBranchId').session(session).lean(), 'Không tìm thấy sản phẩm.');
      if (!product.retailBranchId) await requireSharedCatalog(scope.tenantId, membership, session);
      if (product.status !== 'ARCHIVED') {
        await Product.updateOne(filter, { $set: { status: 'ARCHIVED' }, $unset: { menuPosition: 1, retailPositions: 1 } }, { session });
        await logChange(scope, actorId, 'PRODUCT_ARCHIVE', product._id, session);
      }
      return { id, status: 'ARCHIVED' };
    });
  }

  @Post('products/:id/variants')
  async addVariant(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const input = read(variantSchema, body);
    assertCustomBarcode(input.barcode);
    const productId = read(objectId, params.id);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      const product = found(await Product.findOne({ ...productBranchFilter(scope), _id: productId }).select('productType warehouseItemId').session(session).lean());
      if (product.warehouseItemId) throw new ConflictException('Mỗi mặt hàng kho có một đơn vị bán.');
      const variant = await ProductVariant.insertOne({ tenantId: scope.tenantId, productId, ...input, sku: variantSku(input.sku, branch.mode, product.productType) }, { session });
      await logChange(scope, actorId, 'VARIANT_CREATE', variant._id, session);
      return { ...variant.toObject({ flattenMaps: true }), internalBarcode: internalBarcode('S', variant._id) };
    });
  }

  @Patch('products/:id/variants/:variantId')
  async updateVariant(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string; variantId: string }, @Body() body: unknown) {
    const input = read(variantSchema.partial().extend({ costPrice: variantSchema.shape.costPrice.removeDefault().optional() })
      .refine(value => Object.keys(value).length > 0), body);
    const productId = read(objectId, params.id);
    const variantId = read(objectId, params.variantId);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'products.write', session);
      const product = found(await Product.findOne({ ...productBranchFilter(scope), _id: productId }).select('warehouseItemId').session(session).lean());
      if (product.warehouseItemId) throw new ConflictException('Sửa giá trong sản phẩm bán lẻ và sửa thông tin hàng tại Kho hàng.');
      const filter = { _id: variantId, productId, tenantId: scope.tenantId };
      if (input.barcode) {
        const existing = found(await ProductVariant.findOne(filter).select('barcode').session(session).lean());
        assertCustomBarcode(input.barcode, existing.barcode);
      }
      const variant = found(await ProductVariant.findOneAndUpdate(filter,
        { $set: input }, { session, returnDocument: 'after', runValidators: true }).select('-tracked').lean());
      await logChange(scope, actorId, 'VARIANT_UPDATE', variant._id, session);
      return { ...variant, internalBarcode: internalBarcode('S', variant._id) };
    });
  }

  @Patch('products/:id/variants/:variantId/branch-price')
  async price(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string; variantId: string }, @Body() body: unknown) {
    const { price } = read(z.object({ price: vnd.nullable() }).strict(), body);
    const productId = read(objectId, params.id);
    const variantId = read(objectId, params.variantId);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'branch-prices.write', session);
      found(await Product.exists({ ...productBranchFilter(scope), _id: productId }).session(session));
      const variant = found(await ProductVariant.exists({ _id: variantId, productId, tenantId: scope.tenantId }).session(session));
      const filter = { ...scope, variantId: variant._id };
      if (price === null) {
        await BranchProductPrice.updateOne(filter, { $unset: { price: 1 } }, { session });
        await BranchProductPrice.deleteOne({ ...filter, paused: { $ne: true } }, { session });
      }
      else await BranchProductPrice.updateOne(filter, { $set: { price } }, { upsert: true, runValidators: true, session });
      await logChange(scope, actorId, 'BRANCH_PRICE_SET', variant._id, session, { price });
      return { price };
    });
  }

  @Patch('products/:id/variants/:variantId/availability')
  async availability(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string; variantId: string }, @Body() body: unknown) {
    const { paused } = read(z.object({ paused: z.boolean() }).strict(), body);
    const productId = read(objectId, params.id);
    const variantId = read(objectId, params.variantId);
    return transaction(async session => {
      const { scope, actorId } = await access(req, params.tenantId, params.branchId, 'catalog.availability', session);
      found(await Product.exists({ ...productBranchFilter(scope), _id: productId }).session(session));
      const variant = found(await ProductVariant.exists({ _id: variantId, productId, tenantId: scope.tenantId }).session(session));
      const filter = { ...scope, variantId: variant._id };
      if (paused) await BranchProductPrice.updateOne(filter, { $set: { paused } }, { upsert: true, session });
      else {
        await BranchProductPrice.updateOne(filter, { $unset: { paused: 1 } }, { session });
        await BranchProductPrice.deleteOne({ ...filter, price: null }, { session });
      }
      await logChange(scope, actorId, 'BRANCH_AVAILABILITY_SET', variant._id, session, { paused });
      return { paused };
    });
  }

  @Patch('products/:id/availability')
  async dishAvailability(@Req() req: Request, @Param() params: { tenantId: string; branchId: string; id: string }, @Body() body: unknown) {
    const { paused } = read(z.object({ paused: z.boolean() }).strict(), body);
    const productId = read(objectId, params.id);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, params.tenantId, params.branchId, 'catalog.availability', session);
      if (!tableBranchModes.includes(branch.mode)) throw new ConflictException('Thao tác này chỉ áp dụng cho thực đơn tại bàn.');
      const product = found(await Product.exists({ tenantId: scope.tenantId, _id: productId, status: 'ACTIVE', ...productTypeFilter('FOOD') }).session(session));
      const filter = { ...scope, productId: product._id };
      if (paused) await UnavailableProduct.updateOne(filter, { $setOnInsert: filter }, { upsert: true, session });
      else {
        await UnavailableProduct.deleteOne(filter, { session });
        const items = await ProductVariant.find({ tenantId: scope.tenantId, productId }).select('_id').session(session).lean();
        const variants = { ...scope, variantId: { $in: items.map(item => item._id) }, paused: true };
        if (items.length && await BranchProductPrice.countDocuments(variants).session(session) === items.length) {
          await BranchProductPrice.updateMany(variants, { $unset: { paused: 1 } }, { session });
        }
      }
      await logChange(scope, actorId, 'DISH_AVAILABILITY_SET', product._id, session, { paused });
      return { paused };
    });
  }

}

@Controller('product-images')
export class ProductImagesController {
  @Get(':id/:version')
  @Header('Cache-Control', 'public, max-age=300')
  async image(@Param('id') rawId: string, @Param('version') rawVersion: string) {
    const id = read(objectId, rawId);
    const version = read(z.string().regex(/^[a-f0-9]{32}$/), rawVersion);
    const product = found(await Product.findOne({ _id: id, 'imageFile.version': version }).select('imageFile'));
    const image = found(product.imageFile);
    return new StreamableFile(image.bytes, { type: image.contentType, length: image.bytes.length });
  }
}
