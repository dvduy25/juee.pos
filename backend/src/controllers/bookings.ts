import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, NotFoundException, Param, Patch, Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { ClientSession, Types } from 'mongoose';
import { z } from 'zod';
import { transaction } from '../config/db';
import { verifyOrigin } from '../middleware/auth';
import { access, assertRestaurantMode, logChange, recordEvent, type Scope } from '../middleware/business-access';
import { BookingRequest, Branch, BuffetPackage, DiningTable, HotelPackage, MemberPlan, Subscription, Tenant, TicketType,
  bookingRequestStates, tableBranchModes, type BranchMode } from '../models';
import { bookingCoverPath, readBookingCover, serveBookingCover } from '../services/booking-cover';
import { productImageLimits } from '../services/product-image';
import { idempotent } from '../services/sales';
import { businessAccessStatus } from '../services/tenants';
import { ticketWindowState } from '../services/ticket-rules';
import { mongoId } from '../utils/db';
import { accountPhone, label, objectId, read } from '../validators/common';

const dayMs = 86_400_000;
const pageSize = 30;
const unavailable = 'Chi nhánh hiện không nhận đặt trước qua link này.';
const addressPart = z.string().max(90).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-f0-9]{24})?$/i)
  .transform(value => value.toLowerCase());
const coverVersion = z.string().regex(/^[a-f0-9]{32}$/);
const bookingInput = z.object({
  guestName: label,
  phone: accountPhone,
  startsAt: z.string().datetime({ offset: true }).transform(value => new Date(value)),
  endsAt: z.string().datetime({ offset: true }).transform(value => new Date(value)).optional(),
  partySize: z.number().int().min(1).max(100),
  optionId: objectId.optional(),
  note: z.string().trim().max(500).optional(),
}).strict();
const queueQuery = z.object({
  status: z.enum(bookingRequestStates).default('PENDING'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  desk: z.literal('1').optional(),
}).strict();

async function bookingScope(rawStore: string, rawBranch: string): Promise<Scope> {
  const store = read(addressPart, rawStore);
  const branch = read(addressPart, rawBranch);
  const storeId = objectId.safeParse(store);
  const branchId = objectId.safeParse(branch);
  const tenantId = storeId.success ? mongoId(storeId.data) :
    (await Tenant.findOne({ bookingSlug: store, locked: { $ne: true } }).select('_id').lean())?._id;
  if (!tenantId) throw new NotFoundException(unavailable);
  const resolvedBranch = branchId.success ? mongoId(branchId.data) :
    (await Branch.findOne({ tenantId, bookingSlug: branch }).select('_id').lean())?._id;
  if (!resolvedBranch) throw new NotFoundException(unavailable);
  return { tenantId, branchId: resolvedBranch };
}

async function publicBranch(scope: Scope, session?: ClientSession) {
  const branchKey = { _id: scope.branchId, tenantId: scope.tenantId };
  const branchFilter = { ...branchKey, onlineBookingEnabled: true };
  const branch = session
    ? await Branch.findOneAndUpdate(branchFilter, { $set: { writeToken: randomUUID() } }, { session, timestamps: false }).select('name mode').lean()
    : await Branch.findOne(branchFilter).select('name mode bookingCoverVersion').lean();
  const paused = branch ? null : await Branch.findOne({ ...branchKey, onlineBookingEnabled: false, onlineBookingPaused: true })
    .select('mode onlineBookingPauseReason').session(session ?? null).lean();
  if (!branch && !paused) throw new NotFoundException(unavailable);
  const tenant = await Tenant.findOne({ _id: scope.tenantId, locked: { $ne: true } }).select('name').session(session ?? null).lean();
  const subscription = await Subscription.findOne({ tenantId: scope.tenantId }).select('status').session(session ?? null).lean();
  if (!tenant || businessAccessStatus(subscription?.status) !== 'ACTIVE') {
    throw new NotFoundException(unavailable);
  }
  if (!branch) throw new NotFoundException({ code: 'BOOKING_PAUSED',
    message: paused?.mode === 'TICKETS' ? 'Đã dừng bán vé' :
      paused?.onlineBookingPauseReason === 'FULL' ? 'Đã hết bàn' : 'Đã dừng nhận khách' });
  return { storeName: tenant.name, branchName: branch.name, mode: branch.mode,
    coverUrl: bookingCoverPath(scope, branch.bookingCoverVersion) };
}

type BookingOption = { _id: Types.ObjectId; name: string; durationHours?: number | null };

async function bookingOptions(scope: Scope, mode: BranchMode, optionId?: string, session?: ClientSession): Promise<BookingOption[]> {
  const filter = { ...scope, ...(optionId ? { _id: optionId } : {}) };
  const sort = { name: 1, _id: 1 } as const;
  switch (mode) {
    case 'TICKETS': {
      const now = new Date();
      const types = await TicketType.find({ ...filter, active: true }).select('name saleStartsAt saleEndsAt admissionEndsAt')
        .sort(sort).session(session ?? null).lean();
      return types.filter(type => ticketWindowState(type.saleStartsAt, type.saleEndsAt ?? type.admissionEndsAt, now) === 'OPEN');
    }
    case 'HOTEL':
      return HotelPackage.find({ ...filter, active: true }).select('name durationHours').sort(sort).session(session ?? null).lean();
    case 'GYM':
    case 'POOL':
      return MemberPlan.find({ ...filter, active: true }).select('name').sort(sort).session(session ?? null).lean();
    case 'HYBRID':
    case 'CAFE':
    case 'RESTAURANT':
      return BuffetPackage.find({ ...filter, enabled: true }).select('name').sort(sort).session(session ?? null).lean();
    default:
      return [];
  }
}

@Controller('bookings/:store/:branch')
export class PublicBookingsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async info(@Param('store') store: string, @Param('branch') branch: string) {
    const scope = await bookingScope(store, branch);
    const info = await publicBranch(scope);
    const options = await bookingOptions(scope, info.mode);
    return { ...info, ...(options.length || info.mode === 'TICKETS' ? {
      options: options.map(option => ({ id: String(option._id), name: option.name, durationHours: option.durationHours })),
    } : {}) };
  }

  @Get('cover/:version')
  async cover(@Param('store') store: string, @Param('branch') branch: string, @Param('version') rawVersion: string) {
    const version = read(coverVersion, rawVersion);
    const scope = await bookingScope(store, branch);
    await publicBranch(scope);
    return serveBookingCover(scope, version, true);
  }

  @Post()
  async create(@Req() req: Request, @Param('store') store: string, @Param('branch') branch: string, @Body() body: unknown) {
    verifyOrigin(req);
    const input = read(bookingInput, body);
    const scope = await bookingScope(store, branch);
    return idempotent(scope, 'online-booking', req.get('idempotency-key'), input, async session => {
      const { mode } = await publicBranch(scope, session);
      const { optionId, ...details } = input;
      if (mode === 'TICKETS' && !optionId) throw new BadRequestException('Hãy chọn loại vé.');
      const option = optionId && (await bookingOptions(scope, mode, optionId, session))[0];
      if (optionId && !option) throw new ConflictException('Vé hoặc gói đã chọn hiện không khả dụng. Hãy tải lại trang để chọn lại.');
      const now = Date.now();
      const startsAt = input.startsAt.getTime();
      if (!Number.isFinite(startsAt) || startsAt <= now || startsAt > now + 180 * dayMs) {
        throw new BadRequestException('Chọn thời gian đến trong vòng 180 ngày tới.');
      }
      const durationHours = option ? option.durationHours : undefined;
      const endsAt = durationHours ? startsAt + durationHours * 3_600_000 : input.endsAt?.getTime() ?? NaN;
      if (mode === 'HOTEL' && (!Number.isFinite(endsAt) || endsAt <= startsAt || (!durationHours && endsAt > startsAt + 30 * dayMs))) {
        throw new BadRequestException('Thời gian trả phòng phải sau giờ nhận phòng và cách tối đa 30 ngày.');
      }
      // publicBranch takes a branch write lock inside this transaction, so concurrent requests see the first booking.
      if (tableBranchModes.includes(mode) && await BookingRequest.exists({ ...scope, phone: details.phone,
        status: { $in: ['PENDING', 'CONFIRMED'] }, startsAt: { $gt: new Date(now) },
      }).session(session)) {
        throw new ConflictException({ code: 'BOOKING_PHONE_ALREADY_BOOKED',
          message: 'Số điện thoại này đã có yêu cầu đặt bàn tại chi nhánh. Vui lòng liên hệ chi nhánh để đổi lịch.' });
      }
      const booking = await BookingRequest.insertOne({ ...scope, ...details,
        option: option ? { optionId: option._id, name: option.name } : undefined,
        endsAt: mode === 'HOTEL' ? new Date(endsAt) : undefined }, { session });
      await recordEvent(scope, 'booking.created', booking._id, session);
      return { id: booking.id };
    });
  }
}

@Controller('tenants/:tenantId/branches/:branchId/booking-requests')
export class BookingRequestsController {
  @Get('pending')
  @Header('Cache-Control', 'no-store')
  async pending(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string) {
    const { scope } = await access(req, tenantId, branchId, 'bookings.serve');
    return { count: await BookingRequest.countDocuments({ ...scope, status: 'PENDING' }) };
  }

  @Get()
  async list(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string, @Query() query: unknown) {
    const { status, page, desk } = read(queueQuery, query);
    const { scope, tenant, branch } = await access(req, tenantId, branchId, desk ? 'bookings.serve' : 'bookings.manage');
    const items = await BookingRequest.find({ ...scope, status })
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize + 1)
      .select('guestName phone startsAt endsAt partySize note option createdAt tableId').lean();
    const bookingPath = `/dat-truoc/${tenant.bookingSlug ?? scope.tenantId}/${branch.bookingSlug ?? scope.branchId}`;
    return { enabled: !!branch.onlineBookingEnabled, bookingPath, coverVersion: branch.bookingCoverVersion,
      items: items.slice(0, pageSize), hasMore: items.length > pageSize && page < 1000 };
  }

  @Patch('settings')
  async settings(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string, @Body() body: unknown) {
    verifyOrigin(req);
    const { enabled, reason } = read(z.object({ enabled: z.boolean(), reason: z.literal('FULL').optional() })
      .strict().refine(input => !input.enabled || !input.reason), body);
    return transaction(async session => {
      const { scope, branch } = await access(req, tenantId, branchId, 'bookings.configure', session);
      if (reason) assertRestaurantMode(branch.mode);
      await Branch.updateOne({ _id: scope.branchId, tenantId: scope.tenantId },
        { $set: { onlineBookingEnabled: enabled, onlineBookingPaused: !enabled, ...(reason && { onlineBookingPauseReason: reason }) },
          ...(!reason && { $unset: { onlineBookingPauseReason: 1 } }) }, { session });
      return { enabled };
    });
  }

  @Get('cover/:version')
  async previewCover(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string, @Param('version') version: string) {
    const { scope } = await access(req, tenantId, branchId, 'bookings.configure');
    return serveBookingCover(scope, read(coverVersion, version));
  }

  @Patch('cover')
  @UseInterceptors(FileInterceptor('image', { limits: productImageLimits }))
  async saveCover(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string,
    @UploadedFile() file?: { buffer: Buffer }) {
    verifyOrigin(req);
    await access(req, tenantId, branchId, 'bookings.configure');
    const cover = await readBookingCover(file);
    return transaction(async session => {
      const { scope } = await access(req, tenantId, branchId, 'bookings.configure', session);
      await Branch.updateOne({ _id: scope.branchId, tenantId: scope.tenantId },
        { $set: { bookingCoverVersion: cover.version, bookingCoverBytes: cover.bytes } }, { session });
      return { coverVersion: cover.version };
    });
  }

  @Delete('cover')
  async removeCover(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string) {
    verifyOrigin(req);
    return transaction(async session => {
      const { scope } = await access(req, tenantId, branchId, 'bookings.configure', session);
      await Branch.updateOne({ _id: scope.branchId, tenantId: scope.tenantId },
        { $unset: { bookingCoverVersion: 1, bookingCoverBytes: 1 } }, { session });
      return { coverVersion: null };
    });
  }

  @Patch(':id')
  async review(@Req() req: Request, @Param('tenantId') tenantId: string, @Param('branchId') branchId: string,
    @Param('id') id: string, @Body() body: unknown) {
    verifyOrigin(req);
    const { status, tableId } = read(z.object({ status: z.enum(['CONFIRMED', 'DECLINED']), tableId: objectId.optional() })
      .strict().refine(value => !value.tableId || value.status === 'CONFIRMED'), body);
    const desk = req.query.desk === '1';
    return transaction(async session => {
      const { scope, branch, actorId } = await access(req, tenantId, branchId, desk ? 'bookings.serve' : 'bookings.manage', session);
      if (tableId) assertRestaurantMode(branch.mode);
      const booking = await BookingRequest.findOneAndUpdate({ ...scope, _id: read(objectId, id), status: 'PENDING' },
        { $set: { status, reviewedBy: actorId, ...(tableId ? { tableId } : {}) } },
        { session, returnDocument: 'after' }).select('status guestName phone partySize startsAt note tableId').lean();
      if (!booking) throw new ConflictException('Yêu cầu này đã được xử lý hoặc không còn khả dụng.');
      if (tableId) {
        const table = await DiningTable.findOneAndUpdate({ ...scope, _id: tableId, sessionId: null, reserved: { $ne: true } },
          { $set: { reserved: true, reservation: { guestName: booking.guestName, phone: booking.phone, guests: booking.partySize,
            arrivesAt: booking.startsAt, note: booking.note?.slice(0, 240) } } }, { session }).select('_id').lean();
        if (!table) throw new ConflictException('Bàn này không còn trống. Hãy chọn bàn khác.');
        await logChange(scope, actorId, 'TABLE_RESERVATION', table._id, session, { bookingId: id });
        await recordEvent(scope, 'table.updated', table._id, session);
      }
      return { id: String(booking._id), status, tableId };
    });
  }
}
