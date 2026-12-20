import { HttpException, HttpStatus, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import mongoose, { type ClientSession, type Types } from 'mongoose';
import { signingSecret } from '../middleware/auth';
import * as models from '../models';
import { cloudArchiveSignature, cloudBackupLimit, desktopBindingCollection } from './desktop-mode';

const signature = Buffer.from(cloudArchiveSignature);
const { EJSON } = mongoose.mongo.BSON;
const activeExports = new Set<string>();

// These collections contain business records and can be restricted by tenantId.
const businessModels = [
  models.Branch, models.Membership, models.BranchMenuPhoto, models.BookingRequest,
  models.WarehouseItem, models.WarehouseMovement, models.IngredientShortage, models.PurchaseReceipt,
  models.RetailPromotion, models.CashEntry, models.MemberPlan, models.FacilityMember, models.MemberPayment,
  models.MemberCredential, models.MemberVisit, models.MemberClass, models.HotelRoom, models.HotelPackage,
  models.HotelBooking, models.TicketType, models.TicketSale, models.TicketRefund, models.AdmissionTicket,
  models.StaffIdentity, models.StaffDocument, models.StaffSchedule, models.StaffAttendance,
  models.StaffClockCredential, models.StaffPayRate, models.StaffPayPayment, models.Subscription,
  models.Category, models.Product, models.DishRecipe, models.ProductVariant, models.BranchProductPrice,
  models.BranchProductStock, models.UnavailableProduct, models.BuffetPackage, models.Order, models.Bill,
  models.Payment, models.Refund, models.DiningArea, models.DiningTable, models.TableSession,
  models.KitchenTicket, models.AuditLog, models.Customer, models.Register, models.Shift,
  models.PaymentIntent, models.TaxDeclaration,
];
const projections: Record<string, Record<string, 0>> = {
  Branch: { vnpayMerchantId: 0, cancellationPinHash: 0, memberCheckInKeyHash: 0, memberKioskKeyHash: 0 },
  PaymentIntent: { vnpayMerchantId: 0 },
  AuditLog: { details: 0 },
};
const encode = (row: object) => EJSON.stringify(row, { relaxed: false }) + '\n';
const sourceDb = () => mongoose.connection.db!;

export function desktopCloudKey(userId: string) {
  const secret = process.env.DESKTOP_BACKUP_SECRET || signingSecret();
  return createHmac('sha256', secret).update('juee:desktop-cloud:v1:' + userId).digest();
}

async function ownedStoreIds(ownerId: string, session?: ClientSession) {
  const db = sourceDb();
  const userId = new mongoose.Types.ObjectId(ownerId);
  const memberships = await db.collection('Membership').find({
    userId, role: 'OWNER', disabled: { $ne: true }, archivedAt: null,
  }, { session, projection: { tenantId: 1 } }).toArray();
  const stores = await db.collection('Tenant').find({
    _id: { $in: memberships.map(item => item.tenantId) }, locked: { $ne: true }, demoMode: null,
  }, { session, projection: { _id: 1 } }).toArray();
  return stores.map(item => item._id);
}

export async function webDataSummary(ownerId: string) {
  const tenantIds = await ownedStoreIds(ownerId);
  const branches = tenantIds.length ? await sourceDb().collection('Branch').countDocuments({ tenantId: { $in: tenantIds } }) : 0;
  return { stores: tenantIds.length, branches };
}

type ExportScope = { tenantIds?: Types.ObjectId[] };

async function* exportRows(ownerId: string, scope: ExportScope) {
  const db = sourceDb();
  const owner = new mongoose.Types.ObjectId(ownerId);
  const session = mongoose.connection.getClient().startSession({ snapshot: true });
  try {
    const tenantIds = await ownedStoreIds(ownerId, session);
    if (!tenantIds.length) throw new NotFoundException('Tài khoản này chưa có cửa hàng đứng tên trên JUEE POS Web.');
    scope.tenantIds = tenantIds;
    yield encode({ type: 'archive', database: db.databaseName });
    async function* collection(name: string, documents: AsyncIterable<object> | Iterable<object>) {
      yield encode({ type: 'collection', name, options: {}, indexes: [] });
      let count = 0;
      for await (const document of documents) {
        yield encode({ type: 'document', document });
        count++;
      }
      yield encode({ type: 'collection-end', count });
    }
    const options = { session, promoteValues: false, batchSize: 16 };
    async function* users() {
      yield* db.collection('User').find({ _id: owner, locked: { $ne: true } }, {
        ...options, projection: { name: 1, email: 1, registrationPhone: 1, createdAt: 1 },
      });
      yield* db.collection('User').find({ _id: { $ne: owner }, managedByTenantId: { $in: tenantIds } }, {
        ...options, projection: { name: 1, managedByTenantId: 1, counterUsername: 1, locked: 1, createdAt: 1 },
      });
    }
    yield* collection('User', users());
    // Retain the staff roster through Membership without transferring other users' accounts.
    yield* collection(desktopBindingCollection, [{ _id: 'owner', cloudId: ownerId, localId: ownerId }]);
    yield* collection('Tenant', db.collection('Tenant').find({ _id: { $in: tenantIds } }, options));
    for (const model of businessModels) {
      yield* collection(model.collection.name, db.collection(model.collection.name).find(
        { tenantId: { $in: tenantIds } }, { ...options, projection: projections[model.modelName] },
      ));
    }
    yield encode({ type: 'archive-end' });
  } finally {
    await session.endSession();
  }
}

export async function streamWebData(ownerId: string, send: (file: string, size: number, sha256: string) => Promise<void>) {
  if (activeExports.has(ownerId) || activeExports.size >= 2) {
    throw new HttpException('Đang chuẩn bị dữ liệu tải về. Vui lòng thử lại sau.', HttpStatus.TOO_MANY_REQUESTS);
  }
  activeExports.add(ownerId);
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'juee-web-data-'));
    const file = join(directory, 'workspace.juee-backup');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', desktopCloudKey(ownerId), nonce);
    cipher.setAAD(signature);
    await writeFile(file, Buffer.concat([signature, nonce]), { flag: 'wx', mode: 0o600 });
    let bytes = signature.length + nonce.length + 16;
    const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > cloudBackupLimit) done(new PayloadTooLargeException('Dữ liệu web vượt giới hạn tải về 64 MB.'));
      else done(null, chunk);
    } });
    const scope: ExportScope = {};
    await pipeline(Readable.from(exportRows(ownerId, scope)), createGzip(), cipher, limit, createWriteStream(file, { flags: 'a' }));
    await appendFile(file, cipher.getAuthTag());

    const current = new Set((await ownedStoreIds(ownerId)).map(String));
    if (!scope.tenantIds?.every(id => current.has(String(id)))) {
      throw new NotFoundException('Quyền tải dữ liệu cửa hàng đã thay đổi. Hãy kiểm tra lại.');
    }
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    await send(file, (await stat(file)).size, digest.digest('hex'));
  } finally {
    activeExports.delete(ownerId);
    if (directory) await rm(directory, { force: true, recursive: true }).catch(() => {});
  }
}
