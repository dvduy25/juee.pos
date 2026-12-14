import { randomBytes } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { Scope } from '../middleware/business-access';
import { Category, DiningTable, DishRecipe, FacilityMember, HotelPackage, HotelRoom, MemberPlan, Product, ProductVariant, Register, TicketType,
  WarehouseItem, memberBranchModes, retailBranchModes, tableBranchModes, type BranchMode } from '../models';
import { listWarehouseProduct } from './catalog';
import { facilityToday, nextMemberEnrollment, shiftDays } from './membership-plans';
import { recordWarehouseMovement } from './warehouse';

export const demoNames: Record<BranchMode, string> = {
  RETAIL: 'Bán lẻ mẫu', RESTAURANT: 'Nhà hàng mẫu', HYBRID: 'Cửa hàng kết hợp mẫu', CAFE: 'Quán nước mẫu',
  GYM: 'Phòng gym mẫu', POOL: 'Bể bơi mẫu', HOTEL: 'Khách sạn mẫu', TICKETS: 'Quầy vé mẫu',
};

export async function seedDemo(scope: Scope, mode: BranchMode, actorId: string, session: ClientSession) {
  await Register.insertOne({ ...scope, name: 'Quầy thu ngân mẫu' }, { session });
  if (retailBranchModes.includes(mode)) {
    const category = await Category.insertOne({ tenantId: scope.tenantId, name: 'Hàng mẫu', slug: 'hang-mau' }, { session });
    const products = [{ name: 'Nước suối', price: 10000, cost: 5000 }, { name: 'Nước cam đóng chai', price: 22000, cost: 13000 },
      { name: 'Bánh quy', price: 18000, cost: 9000 }];
    for (const [index, product] of products.entries()) {
      const item = await WarehouseItem.insertOne({ ...scope, code: `MAU-${index + 1}`, barcode: `JUEE-MAU-${index + 1}`, name: product.name,
        unit: 'cái', unitCost: product.cost, categoryId: category._id, minimum: 5000 }, { session });
      await recordWarehouseMovement(scope, item, { operation: 'RECEIPT', quantity: 24000, actorId, note: 'Nhập kho mẫu' }, session);
      await listWarehouseProduct(scope, actorId, { warehouseItemId: String(item._id), price: product.price, description: 'Mặt hàng bán thử' }, session);
    }
  }
  if (tableBranchModes.includes(mode)) {
    const category = await Category.insertOne({ tenantId: scope.tenantId, name: 'Thực đơn mẫu', slug: 'thuc-don-mau' }, { session });
    const cafe = mode === 'CAFE';
    const ingredient = await WarehouseItem.insertOne({ ...scope, code: 'NL-MAU-1', name: cafe ? 'Sữa tươi' : 'Gạo thơm',
      unit: cafe ? 'lít' : 'kg', unitCost: cafe ? 34000 : 21000, minimum: 1000 }, { session });
    await recordWarehouseMovement(scope, ingredient, { operation: 'RECEIPT', quantity: 12000, actorId, note: 'Nhập nguyên liệu mẫu' }, session);
    const dishes = cafe ? [{ name: 'Cà phê sữa', price: 32000 }, { name: 'Cacao sữa', price: 35000 }] :
      [{ name: 'Cơm gà', price: 48000 }, { name: 'Cơm trứng', price: 35000 }];
    for (const [index, dish] of dishes.entries()) {
      const product = await Product.insertOne({ tenantId: scope.tenantId, name: dish.name, categoryId: category._id,
        description: 'Món trong thực đơn dùng thử', productType: 'FOOD', recipeRequired: true }, { session });
      await ProductVariant.insertOne({ tenantId: scope.tenantId, productId: product._id, sku: `MON-MAU-${index + 1}`,
        basePrice: dish.price, costPrice: 0 }, { session });
      await DishRecipe.insertOne({ ...scope, productId: product._id, ingredients: [{ itemId: ingredient._id, quantity: 150 }] }, { session });
    }
    await DiningTable.insertMany(['Bàn 1', 'Bàn 2', 'Bàn 3'].map(name => ({ ...scope, name, qrToken: randomBytes(20).toString('hex') })), { session });
  }
  if (memberBranchModes.includes(mode)) {
    const plan = await MemberPlan.insertOne({ ...scope, name: mode === 'GYM' ? 'Gói tập 30 ngày' : 'Gói bơi 30 ngày',
      kind: 'DAY', units: 30, price: mode === 'GYM' ? 350000 : 250000 }, { session });
    const enrollment = nextMemberEnrollment(plan, undefined, shiftDays(facilityToday(), -27));
    await FacilityMember.insertOne({ ...scope, name: 'Hội viên mẫu', phone: '0000000001', code: 'HV-MAU-01', enrollment }, { session });
  }
  if (mode === 'HOTEL') {
    await HotelRoom.insertMany(['101', '102'].map(code => ({ ...scope, code, category: 'Phòng tiêu chuẩn',
      capacity: 2, nightlyRate: 420000, hourlyRate: 90000 })), { session });
    await HotelPackage.insertOne({ ...scope, name: 'Gói nghỉ 3 tiếng', durationHours: 3, price: 200000 }, { session });
  }
  if (mode === 'TICKETS') {
    await TicketType.insertMany([{ ...scope, name: 'Vé người lớn', price: 60000 }, { ...scope, name: 'Vé trẻ em', price: 40000 }], { session });
  }
}
