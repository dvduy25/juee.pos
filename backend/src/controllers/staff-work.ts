import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Headers, Param, Patch,
  Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import { transaction } from '../config/db';
import { verifyOrigin } from '../middleware/auth';
import { access, logChange, type Scope } from '../middleware/business-access';
import { Branch, Membership, StaffAttendance, StaffIdentity, StaffSchedule, User, staffShiftKinds, type Role } from '../models';
import { scopedRoute } from '../routes/branch';
import { isStayDate } from '../services/hotel-stays';
import { facilityToday, shiftDays } from '../services/membership-plans';
import { activeStaffPayRate } from '../services/payroll';
import { idempotent } from '../services/sales';
import { clockIn, clockOut, findOpenAttendance, staffEmployee } from '../services/staff-attendance';
import { saveStaffIdentity, staffAvatarImage } from '../services/staff-identity';
import { productImageLimits, readProductImage } from '../services/product-image';
import { expandStaffShiftRange, expandStaffShifts, expandStaffWeeklyRange, isSameStaffWeek, staffShiftOnDate, staffShiftStatus } from '../services/staff-shifts';
import { found, mongoId } from '../utils/db';
import { label, objectId, read } from '../validators/common';
import { pageSchema } from '../validators/sales';
import { payrollDay } from '../validators/staff-pay-rate';

type Route = { tenantId: string; branchId: string; id: string };
const dateTime = z.string().datetime({ offset: true }).transform(value => new Date(value));
const scheduleInput = z.object({ membershipId: objectId, title: label, note: z.string().trim().max(500).optional(),
  startsAt: dateTime, endsAt: dateTime, kind: z.enum(staffShiftKinds).default('FIXED'),
  targetMinutes: z.number().int().min(1).max(1440).optional(),
  throughDate: z.string().refine(isStayDate).optional(), weeklyThrough: z.string().refine(isStayDate).optional(),
  applyFollowing: z.boolean().optional(),
  repeatWeeks: z.number().int().min(1).max(26).default(1),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).refine(items => new Set(items).size === items.length).optional(),
}).strict();
const periodInput = z.object({ day: z.string().refine(isStayDate).optional(), page: pageSchema, view: z.enum(['mine', 'branch']).default('mine') });
const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).refine(value => value >= '1970-01' && value < '9999-12');
const photoVersionInput = z.string().regex(/^[a-f0-9]{32}$/);
const exchangeInput = z.union([
  z.object({ expectedMembershipId: objectId, membershipId: objectId }).strict(),
  z.object({ expectedMembershipId: objectId, otherScheduleId: objectId, otherMembershipId: objectId }).strict(),
]);
const outsideReviewInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('WORK'), approved: z.boolean() }).strict(),
  z.object({ action: z.literal('OVERTIME'), minutes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable() }).strict(),
]);

async function requireOwnerForOwnerReview(scope: Scope, role: Role, employeeId: Types.ObjectId, session: ClientSession) {
  if (role !== 'OWNER' && await Membership.exists({ _id: employeeId, tenantId: scope.tenantId, role: 'OWNER' }).session(session)) {
    throw new ForbiddenException();
  }
}

async function checkStaffAvailability(scope: Scope, memberId: Types.ObjectId, times: { startsAt: Date; endsAt: Date }[],
  excluded: Types.ObjectId[], session: ClientSession) {
  if (await StaffSchedule.exists({ tenantId: scope.tenantId, membershipId: memberId, canceledAt: null,
    $or: times.map(time => ({ startsAt: { $lt: time.endsAt }, endsAt: { $gt: time.startsAt } })),
    ...(excluded.length && { _id: { $nin: excluded } }) }).session(session)) {
    throw new ConflictException('Nhân viên đã có ca trùng giờ tại một chi nhánh.');
  }
}

type ScheduleAttendance = { firstIn: Date; lastOut?: Date | null; open: number; paid: boolean };

async function attendanceBySchedule(scope: Scope, scheduleIds: Types.ObjectId[]) {
  if (!scheduleIds.length) return new Map<string, ScheduleAttendance>();
  const records = await StaffAttendance.aggregate<ScheduleAttendance & { _id: Types.ObjectId }>([
    { $match: { ...scope, scheduleId: { $in: scheduleIds } } },
    { $group: { _id: '$scheduleId', firstIn: { $min: '$checkedInAt' }, lastOut: { $max: '$checkedOutAt' },
      open: { $max: { $cond: [{ $eq: ['$status', 'OPEN'] }, 1, 0] } },
      paid: { $max: { $eq: [{ $type: '$payrollPaymentId' }, 'objectId'] } } } },
  ]);
  return new Map(records.map(record => [String(record._id), record]));
}

function clockMethod(current?: string, scanned?: string): 'MANUAL' | 'FACE' {
  if (!scanned) return 'MANUAL';
  if (current !== scanned) throw new ConflictException('Ảnh hồ sơ đã thay đổi. Hãy mở lại mục quét mặt rồi thử lại.');
  return 'FACE';
}

function week(day = facilityToday()) {
  const start = new Date(`${day}T00:00:00+07:00`);
  const end = new Date(`${shiftDays(day, 7)}T00:00:00+07:00`);
  if (!Number.isFinite(+end)) throw new BadRequestException('Ngày bắt đầu tuần không hợp lệ.');
  return { start, end };
}

@Controller(scopedRoute)
export class StaffWorkController {
  @Get('staff-schedules/shift-duration')
  async shiftDuration(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { membershipId, on } = read(z.object({ membershipId: objectId, on: payrollDay }).strict(), query);
    const { scope } = await access(req, route.tenantId, route.branchId, 'staff.schedule');
    const employee = await staffEmployee(scope, membershipId);
    const rate = await activeStaffPayRate(scope, employee.memberId, on);
    return { shiftMinutes: rate?.unit === 'SHIFT' ? rate.shiftMinutes ?? null : null };
  }

  @Get('staff-schedules')
  async schedules(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { view, day, page, singleDay } = read(periodInput.extend({ singleDay: z.literal('true').optional() }), query);
    const { scope, membership } = await access(req, route.tenantId, route.branchId, view === 'branch' ? 'staff.schedule' : 'staff.clock');
    const effectiveDay = day ?? facilityToday();
    const { start, end } = week(effectiveDay);
    const schedules = await StaffSchedule.find({ ...scope, ...(view === 'mine' && { membershipId: membership._id }),
      ...(singleDay ? { startsAt: { $gte: start, $lt: new Date(`${shiftDays(effectiveDay, 1)}T00:00:00+07:00`) } } :
        { startsAt: { $lt: end }, endsAt: { $gt: start } }) })
      .sort('startsAt _id').skip((page - 1) * 50).limit(50).lean();
    const worked = await attendanceBySchedule(scope, schedules.map(item => item._id));
    const now = new Date();
    return schedules.map(item => {
      const attendance = worked.get(String(item._id));
      return { ...item, hasAttendance: !!attendance, attendance, state: staffShiftStatus(item, attendance, now) };
    });
  }

  @Get('staff-calendar')
  async calendar(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { month, view } = read(z.object({ month: monthInput, view: periodInput.shape.view }), query);
    const { scope, membership } = await access(req, route.tenantId, route.branchId, view === 'branch' ? 'staff.schedule' : 'staff.clock');
    const start = new Date(`${month}-01T00:00:00+07:00`);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate());
    const employeeFilter = view === 'mine' ? { membershipId: membership._id } : {};
    const dateFilter = { $gte: start, $lt: end };
    const [schedules, unscheduled] = await Promise.all([
      StaffSchedule.find({ ...scope, ...employeeFilter, canceledAt: null, startsAt: dateFilter }).select('startsAt endsAt leaveAt defaultPresent').lean(),
      StaffAttendance.aggregate<{ _id: string; count: number }>([
        { $match: { ...scope, ...employeeFilter, scheduleId: null, checkedInAt: dateFilter } },
        { $group: { _id: { $dateToString: { date: '$checkedInAt', format: '%Y-%m-%d', timezone: '+07:00' } }, count: { $sum: 1 } } },
      ]),
    ]);
    const worked = await attendanceBySchedule(scope, schedules.map(item => item._id));
    const days: Record<string, { total: number; attended: number; expectedPresent: number; leave: number; absent: number; unscheduled: number }> = {};
    const summaryFor = (day: string) => days[day] ??= { total: 0, attended: 0, expectedPresent: 0, leave: 0, absent: 0, unscheduled: 0 };
    const now = new Date();
    for (const shift of schedules) {
      const day = facilityToday(+shift.startsAt);
      const summary = summaryFor(day);
      const status = staffShiftStatus(shift, worked.get(String(shift._id)), now);
      summary.total++;
      if (status === 'ATTENDED' || status === 'WORKING') summary.attended++;
      if (status === 'EXPECTED_PRESENT') summary.expectedPresent++;
      if (status === 'LEAVE') summary.leave++;
      if (status === 'ABSENT') summary.absent++;
    }
    for (const day of unscheduled) summaryFor(day._id).unscheduled = day.count;
    return days;
  }

  @Patch('staff-schedules/:id/leave')
  leave(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    const id = read(objectId, route.id);
    const { reason } = read(z.object({ reason: label.nullable() }).strict(), body);
    return transaction(async session => {
      const { scope, actorId } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const shift = found(await StaffSchedule.findOne({ ...scope, _id: id, canceledAt: null }).session(session),
        'Không tìm thấy ca làm.');
      if (await StaffAttendance.exists({ ...scope, scheduleId: shift._id }).session(session)) {
        throw new ConflictException('Ca đã có chấm công.');
      }
      shift.set({ leaveAt: reason === null ? undefined : new Date(), leaveReason: reason ?? undefined, overtimeApprovedAt: undefined });
      await shift.save({ session });
      await logChange(scope, actorId, reason === null ? 'STAFF_LEAVE_CLEAR' : 'STAFF_LEAVE_SET', shift._id, session, { reason });
      return { id };
    });
  }

  @Patch('staff-schedules/:id/overtime')
  approveOvertime(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    verifyOrigin(req);
    const id = read(objectId, route.id);
    const { approved, expectedMembershipId } = read(z.object({ approved: z.boolean(), expectedMembershipId: objectId }).strict(), body);
    return transaction(async session => {
      const { scope, actorId, membership } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const shift = found(await StaffSchedule.findOne({ ...scope, _id: id, canceledAt: null, leaveAt: null }).session(session),
        'Không tìm thấy ca làm.');
      if (!shift.membershipId.equals(expectedMembershipId)) throw new ConflictException('Người làm ca đã thay đổi. Hãy tải lại lịch ca.');
      await requireOwnerForOwnerReview(scope, membership.role, shift.membershipId, session);
      if (await StaffAttendance.exists({ ...scope, scheduleId: shift._id, payrollPaymentId: { $type: 'objectId' } }).session(session)) {
        throw new ConflictException('Ca này đã trả lương.');
      }
      if (!!shift.overtimeApprovedAt !== approved) {
        shift.overtimeApprovedAt = approved ? new Date() : undefined;
        await shift.save({ session });
        await logChange(scope, actorId, approved ? 'STAFF_OVERTIME_APPROVE' : 'STAFF_OVERTIME_REVOKE', shift._id, session,
          { membershipId: shift.membershipId });
      }
      return { id, approved };
    });
  }

  @Post('staff-schedules')
  schedule(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    return this.saveSchedule(req, route, read(scheduleInput, body));
  }

  @Patch('staff-schedules/:id')
  editSchedule(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    return this.saveSchedule(req, route, read(scheduleInput, body), read(objectId, route.id));
  }

  @Patch('staff-schedules/:id/exchange')
  exchangeSchedule(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    const id = read(objectId, route.id);
    const input = read(exchangeInput, body);
    return transaction(async session => {
      const { scope, actorId } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const shift = await this.editableSchedule(scope, id, session);
      const other = 'otherScheduleId' in input ? await this.editableSchedule(scope, input.otherScheduleId, session) : undefined;
      if (shift.leaveAt || other?.leaveAt) throw new ConflictException('Hãy bỏ trạng thái nghỉ làm trước khi đổi ca.');
      if (!shift.membershipId.equals(input.expectedMembershipId) ||
          (other && 'otherMembershipId' in input && !other.membershipId.equals(input.otherMembershipId))) {
        throw new ConflictException('Người làm ca đã thay đổi. Hãy mở lại chức năng Đổi ca.');
      }
      const replacementId = 'membershipId' in input ? input.membershipId : input.otherMembershipId;
      if (shift.membershipId.equals(replacementId)) throw new BadRequestException('Hãy chọn một nhân viên khác.');
      const replacement = await staffEmployee(scope, replacementId, session);
      const excluded = other ? [shift._id, other._id] : [shift._id];
      await checkStaffAvailability(scope, replacement.memberId, [shift], excluded, session);
      if (other) {
        const current = await staffEmployee(scope, shift.membershipId, session);
        await checkStaffAvailability(scope, current.memberId, [other], excluded, session);
        other.set({ membershipId: current.memberId, staffName: current.staffName, seriesId: undefined, overtimeApprovedAt: undefined,
          defaultPresent: current.scheduleType ? current.scheduleType === 'FIXED' : undefined });
        await other.save({ session });
      }
      shift.set({ membershipId: replacement.memberId, staffName: replacement.staffName, seriesId: undefined, overtimeApprovedAt: undefined,
        defaultPresent: replacement.scheduleType ? replacement.scheduleType === 'FIXED' : undefined });
      await shift.save({ session });
      await logChange(scope, actorId, 'STAFF_SCHEDULE_EXCHANGE', shift._id, session, {
        previousMembershipId: input.expectedMembershipId, membershipId: replacement.memberId, otherScheduleId: other?._id,
      });
      return { id, ...(other && { otherScheduleId: String(other._id) }) };
    });
  }

  private saveSchedule(req: Request, route: Route, input: z.output<typeof scheduleInput>, id?: string) {
    const { membershipId, repeatWeeks, weekdays, throughDate, weeklyThrough, applyFollowing, startsAt, endsAt, kind: requestedKind, ...fields } = input;
    if (weeklyThrough && (id || throughDate || repeatWeeks > 1 || applyFollowing)) {
      throw new BadRequestException('Cách xếp lịch theo tuần không hợp lệ.');
    }
    const repeated = !weeklyThrough && (repeatWeeks > 1 || !!weekdays?.length);
    if ((repeated || throughDate) && (id || requestedKind !== 'FIXED')) {
      throw new BadRequestException('Chỉ xếp nhiều ngày khi tạo ca cố định.');
    }
    if ((throughDate && repeated) || (applyFollowing && (!id || requestedKind !== 'FIXED'))) {
      throw new BadRequestException('Cách xếp lịch cố định không hợp lệ.');
    }
    const times = weeklyThrough ? expandStaffWeeklyRange(startsAt, endsAt, weeklyThrough, weekdays) :
      throughDate ? expandStaffShiftRange(startsAt, endsAt, throughDate) : expandStaffShifts(startsAt, endsAt, repeatWeeks, weekdays);
    return transaction(async session => {
      const { scope, actorId } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const now = new Date();
      if (times[0].endsAt <= now) throw new BadRequestException('Chọn một ca chưa kết thúc.');
      const existing = id ? await this.editableSchedule(scope, id, session) : undefined;
      const { memberId, staffName, scheduleType } = await staffEmployee(scope, membershipId, session);
      const kind = id ? requestedKind : scheduleType ?? requestedKind;
      if (fields.targetMinutes !== undefined && (kind !== 'FLEXIBLE' || fields.targetMinutes * 60_000 > +endsAt - +startsAt)) {
        throw new BadRequestException('Số phút làm chuẩn chỉ áp dụng cho ca linh động và phải nằm trong khung giờ ca.');
      }
      if (scheduleType === 'FLEXIBLE' && (applyFollowing || !isSameStaffWeek(startsAt, times[times.length - 1].startsAt))) {
        throw new BadRequestException('Hãy xếp ca không cố định trong từng tuần, từ thứ Hai đến Chủ nhật.');
      }
      const following = applyFollowing && existing ? await this.followingSchedules(scope, existing, memberId, startsAt, now, session) : [];
      const updates = following.map(item => ({ item, time: staffShiftOnDate(startsAt, endsAt, item.startsAt) }));
      const replaced = existing ? [existing._id, ...following.map(item => item._id)] : [];
      await checkStaffAvailability(scope, memberId, [...times, ...updates.map(update => update.time)], replaced, session);
      const assignment = { ...fields, kind, targetMinutes: fields.targetMinutes, membershipId: memberId, staffName,
        defaultPresent: scheduleType ? scheduleType === 'FIXED' : undefined };
      if (existing) {
        const seriesId = existing.membershipId.equals(memberId) && kind === 'FIXED' &&
          (applyFollowing || +startsAt === +existing.startsAt)
          ? existing.seriesId : undefined;
        const updateShift = (item: typeof existing, time: typeof times[number]) => {
          const changed = !item.membershipId.equals(memberId) || +item.startsAt !== +time.startsAt || +item.endsAt !== +time.endsAt ||
            (item.targetMinutes ?? undefined) !== fields.targetMinutes;
          item.set({ ...assignment, ...time, ...(changed && { overtimeApprovedAt: undefined }) });
        };
        updateShift(existing, times[0]);
        existing.seriesId = seriesId;
        for (const { item, time } of updates) updateShift(item, time);
        await StaffSchedule.bulkSave([existing, ...following], { session });
        await logChange(scope, actorId, 'STAFF_SCHEDULE_UPDATE', existing._id, session, { ...input, count: 1 + following.length });
        return { ...existing.toObject(), updatedCount: 1 + following.length };
      }
      const seriesId = times.length > 1 ? new Types.ObjectId() : undefined;
      const items = await StaffSchedule.insertMany(times.map(time => ({ ...scope, ...assignment, ...time, seriesId })), { session });
      await logChange(scope, actorId, 'STAFF_SCHEDULE_CREATE', items[0]._id, session, { ...input, seriesId, count: items.length });
      return { ...items[0].toObject(), createdCount: items.length };
    });
  }

  private async followingSchedules(scope: Scope, shift: Awaited<ReturnType<StaffWorkController['editableSchedule']>>,
    memberId: Types.ObjectId, startsAt: Date, now: Date, session: ClientSession) {
    if (!shift.seriesId || shift.kind !== 'FIXED' || !shift.membershipId.equals(memberId) ||
        facilityToday(+shift.startsAt) !== facilityToday(+startsAt)) {
      throw new BadRequestException('Chỉ đổi giờ các ca sau trong cùng lịch cố định của nhân viên.');
    }
    const candidates = await StaffSchedule.find({ ...scope, seriesId: shift.seriesId, membershipId: memberId,
      startsAt: { $gt: shift.startsAt }, endsAt: { $gt: now }, canceledAt: null }).session(session);
    const used = await StaffAttendance.distinct('scheduleId', { ...scope, scheduleId: { $in: candidates.map(item => item._id) } }).session(session);
    const usedIds = new Set(used.map(String));
    return candidates.filter(item => !usedIds.has(String(item._id)));
  }

  private async editableSchedule(scope: Scope, id: string, session: ClientSession) {
    const item = found(await StaffSchedule.findOne({ ...scope, _id: id, canceledAt: null }).session(session), 'Không tìm thấy ca làm.');
    if (item.endsAt <= new Date() || await StaffAttendance.exists({ ...scope, scheduleId: item._id }).session(session)) {
      throw new ConflictException('Ca đã kết thúc hoặc đã có chấm công.');
    }
    return item;
  }

  @Delete('staff-schedules/:id')
  cancelSchedule(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const id = read(objectId, route.id);
    const { series } = read(z.object({ series: z.literal('true').optional() }), query);
    return transaction(async session => {
      const { scope, actorId } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const item = await this.editableSchedule(scope, id, session);
      const now = new Date();
      const candidates = series && item.seriesId ? await StaffSchedule.find({ ...scope, seriesId: item.seriesId,
        startsAt: { $gte: item.startsAt }, endsAt: { $gt: now }, canceledAt: null }).select('_id').session(session).lean() : [item];
      const used = await StaffAttendance.distinct('scheduleId', { ...scope, scheduleId: { $in: candidates.map(shift => shift._id) } }).session(session);
      const usedIds = new Set(used.map(String));
      const ids = candidates.filter(shift => !usedIds.has(String(shift._id))).map(shift => shift._id);
      await StaffSchedule.updateMany({ ...scope, _id: { $in: ids } }, { $set: { canceledAt: now } }, { session });
      await logChange(scope, actorId, 'STAFF_SCHEDULE_CANCEL', item._id, session, { count: ids.length });
      return { id, canceledCount: ids.length };
    });
  }

  @Get('staff-attendance')
  async attendance(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { view, day, page, unscheduled } = read(periodInput.extend({ unscheduled: z.literal('true').optional() }), query);
    const { scope, membership } = await access(req, route.tenantId, route.branchId, view === 'branch' ? 'staff.schedule' : 'staff.clock');
    const { start, end } = week(day ?? shiftDays(facilityToday(), -6));
    const records = await StaffAttendance.find({ ...scope, ...(view === 'mine' && { membershipId: membership._id }),
      ...(unscheduled ? { scheduleId: null, checkedInAt: { $gte: start, $lt: new Date(+start + 86_400_000) } } :
        { checkedInAt: { $lt: end }, $or: [{ status: 'OPEN' }, { checkedOutAt: { $gte: start } }] }),
    })
      .sort('-checkedInAt -_id').skip((page - 1) * 50).limit(50).lean();
    if (view === 'mine' || unscheduled) return records;
    const shifts = await StaffSchedule.find({ ...scope, _id: { $in: records.flatMap(item => item.scheduleId ? [item.scheduleId] : []) },
      canceledAt: null, leaveAt: null }).select('overtimeApprovedAt membershipId').lean();
    const approvals = new Map(shifts.map(item => [String(item._id), item]));
    return records.map(item => {
      const shift = approvals.get(String(item.scheduleId));
      return { ...item, ...(shift?.membershipId.equals(item.membershipId) && { overtimeApproved: !!shift.overtimeApprovedAt }) };
    });
  }

  @Patch('staff-attendance/:id/outside-review')
  reviewOutsideWork(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    verifyOrigin(req);
    const id = read(objectId, route.id);
    const input = read(outsideReviewInput, body);
    return transaction(async session => {
      const { scope, actorId, membership } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const record = found(await StaffAttendance.findOne({ ...scope, _id: id, scheduleId: null }).session(session),
        'Không tìm thấy lượt chấm công ngoài ca.');
      await requireOwnerForOwnerReview(scope, membership.role, record.membershipId, session);
      if (record.payrollPaymentId) throw new ConflictException('Lượt chấm công này đã trả lương.');
      if (input.action === 'WORK') {
        if (!!record.outsideWorkApprovedAt === input.approved) return { id };
        record.outsideWorkApprovedAt = input.approved ? new Date() : undefined;
        if (!input.approved) record.outsideOvertimeMinutes = undefined;
      } else {
        if (!record.outsideWorkApprovedAt) throw new ConflictException('Hãy xác nhận làm ngoài ca trước.');
        if (record.status !== 'CLOSED' || !record.checkedOutAt) throw new ConflictException('Hãy chờ nhân viên check-out để duyệt giờ làm thêm.');
        const workedMinutes = Math.floor((+record.checkedOutAt - +record.checkedInAt) / 60_000);
        if (input.minutes !== null && input.minutes > workedMinutes) {
          throw new BadRequestException('Số phút làm thêm được duyệt phải nằm trong thời gian chấm công thực tế.');
        }
        if ((record.outsideOvertimeMinutes ?? null) === input.minutes) return { id };
        record.outsideOvertimeMinutes = input.minutes ?? undefined;
      }
      await record.save({ session });
      await logChange(scope, actorId, 'STAFF_OUTSIDE_WORK_REVIEW', record._id, session, { ...input, membershipId: record.membershipId });
      return { id };
    });
  }

  @Patch('staff-attendance/:id/camera-review')
  reviewCameraPunch(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    verifyOrigin(req);
    const id = read(objectId, route.id);
    const { decision } = read(z.object({ decision: z.enum(['APPROVED', 'REJECTED']) }).strict(), body);
    return transaction(async session => {
      const { scope, actorId, membership } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const record = found(await StaffAttendance.findOne({ ...scope, _id: id }).session(session), 'Không tìm thấy lượt chấm công.');
      await requireOwnerForOwnerReview(scope, membership.role, record.membershipId, session);
      if (membership.role !== 'OWNER' && record.membershipId.equals(membership._id)) {
        throw new ForbiddenException('Hãy nhờ người quản lý khác hoặc chủ doanh nghiệp xác nhận lượt chấm công của bạn.');
      }
      if (record.status !== 'CLOSED' || record.cameraReview !== 'PENDING' || record.payrollPaymentId) {
        throw new ConflictException('Lượt chấm công này cần kết thúc và đang chờ xác nhận.');
      }
      record.set({ cameraReview: decision, cameraReviewedAt: new Date(), cameraReviewedBy: mongoId(actorId) });
      await record.save({ session });
      await logChange(scope, actorId, 'STAFF_CAMERA_REVIEW', record._id, session, { decision, membershipId: record.membershipId });
      return { id, decision };
    });
  }

  @Get('staff-clock')
  @Header('Cache-Control', 'private, no-store')
  async clock(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { employeeId } = read(z.object({ employeeId: objectId.optional() }), query);
    const { scope, membership } = await access(req, route.tenantId, route.branchId, employeeId ? 'staff.schedule' : 'staff.clock');
    const worker = await staffEmployee(scope, employeeId ?? membership._id);
    const open = await StaffAttendance.findOne({ tenantId: scope.tenantId, membershipId: worker.memberId, status: 'OPEN' }).lean();
    const branch = open && await Branch.findOne({ tenantId: scope.tenantId, _id: open.branchId }).select('name').lean();
    return { open, branchName: branch?.name, staffName: worker.staffName, photoVersion: worker.photoVersion,
      canSetPhoto: !employeeId && (!worker.photoVersion || membership.role === 'OWNER') };
  }

  @Get('staff-clock/recent')
  @Header('Cache-Control', 'private, no-store')
  async recentPunches(@Req() req: Request, @Param() route: Route) {
    const { scope } = await access(req, route.tenantId, route.branchId, 'staff.face-clock');
    const now = Date.now();
    const window = { $gte: new Date(now - 86_400_000), $lte: new Date(now) };
    const limit = 12;
    const recent = (field: 'checkedInAt' | 'checkedOutAt') => StaffAttendance.find({ ...scope, [field]: window })
      .select(field === 'checkedInAt' ? 'staffName checkedInAt scheduledStartsAt' : 'staffName checkedOutAt scheduledEndsAt autoClosedAt')
      .sort({ [field]: -1, _id: -1 }).limit(limit).lean();
    const [arrivals, departures] = await Promise.all([recent('checkedInAt'), recent('checkedOutAt')]);
    return [
      ...arrivals.map(item => {
        const delay = item.scheduledStartsAt ? +item.checkedInAt - +item.scheduledStartsAt : 0;
        return { id: `${item._id}:in`, staffName: item.staffName, at: item.checkedInAt, direction: 'IN',
          ...(delay > 0 && { lateMinutes: Math.floor(delay / 60_000) }) };
      }),
      ...departures.flatMap(item => {
        if (!item.checkedOutAt) return [];
        const offset = !item.autoClosedAt && item.scheduledEndsAt ? +item.checkedOutAt - +item.scheduledEndsAt : 0;
        return [{ id: `${item._id}:out`, staffName: item.staffName, at: item.checkedOutAt, direction: 'OUT',
          ...(item.autoClosedAt && { automatic: true }),
          ...(offset < 0 && { earlyMinutes: Math.floor(-offset / 60_000) }),
          ...(offset > 0 && { lateMinutes: Math.floor(offset / 60_000) }) }];
      }),
    ].sort((a, b) => +b.at - +a.at || b.id.localeCompare(a.id)).slice(0, limit);
  }

  @Get('staff-clock/face-gallery')
  @Header('Cache-Control', 'private, no-store')
  async faceGallery(@Req() req: Request, @Param() route: Route, @Query() query: unknown) {
    const { after } = read(z.object({ after: objectId.optional() }), query);
    const { scope } = await access(req, route.tenantId, route.branchId, 'staff.face-clock');
    const staff = await Membership.find({ tenantId: scope.tenantId, disabled: { $ne: true }, archivedAt: null,
      $or: [{ branchIds: scope.branchId }, { role: 'OWNER' }],
      ...(after && { _id: { $gt: mongoId(after) } }),
    }).select('staffName staffAvatarVersion userId').sort('_id').limit(50).lean();
    const [identities, users] = await Promise.all([
      StaffIdentity.find({ tenantId: scope.tenantId, membershipId: { $in: staff.filter(item => !item.staffAvatarVersion).map(item => item._id) } })
        .select('membershipId avatar.version').lean(),
      User.find({ _id: { $in: staff.flatMap(item => !item.staffName && item.userId ? [item.userId] : []) } }).select('name').lean(),
    ]);
    const photos = new Map(identities.map(item => [String(item.membershipId), item.avatar?.version]));
    const names = new Map(users.map(item => [String(item._id), item.name]));
    return {
      profiles: staff.flatMap(item => {
        const id = String(item._id);
        const photoVersion = item.staffAvatarVersion || photos.get(id);
        return photoVersion ? [{ id, name: item.staffName ?? names.get(String(item.userId)) ?? 'Nhân viên', photoVersion }] : [];
      }),
      after: staff.length === 50 ? String(staff[staff.length - 1]._id) : undefined,
    };
  }

  @Get('staff-clock/face-gallery/:id/:version')
  @Header('Cache-Control', 'private, no-store')
  async facePhoto(@Req() req: Request, @Param() route: Route & { version: string }) {
    const { scope } = await access(req, route.tenantId, route.branchId, 'staff.face-clock');
    const version = read(photoVersionInput, route.version);
    const worker = await staffEmployee(scope, read(objectId, route.id));
    return staffAvatarImage(scope.tenantId, worker.memberId, version);
  }

  @Post('staff-clock/face-punch')
  async facePunch(@Req() req: Request, @Param() route: Route, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    verifyOrigin(req);
    const input = read(z.object({ employeeId: objectId, photoVersion: photoVersionInput, direction: z.enum(['IN', 'OUT']) }).strict(), body);
    const { scope, actorId } = await access(req, route.tenantId, route.branchId, 'staff.face-clock');
    return idempotent(scope, 'STAFF_FACE_PUNCH', key, { ...input, actorId }, async session => {
      await access(req, route.tenantId, route.branchId, 'staff.face-clock', session);
      const worker = await staffEmployee(scope, input.employeeId, session);
      const source = { at: new Date(), method: clockMethod(worker.photoVersion, input.photoVersion), actorId };
      const midnight = new Date(`${facilityToday(+source.at)}T00:00:00+07:00`);
      const missedToday = { tenantId: scope.tenantId, membershipId: worker.memberId, autoClosedAt: { $gte: midnight, $lte: source.at } };
      if (input.direction === 'IN') {
        const attendance = await clockIn(scope, worker, source, session);
        const previous = await StaffAttendance.findOne(missedToday).select('checkedInAt').sort('-autoClosedAt').session(session).lean();
        return { ...attendance, missedPreviousCheckInAt: previous?.checkedInAt };
      }
      const open = await findOpenAttendance(scope.tenantId, worker.memberId, session);
      if (open) return clockOut(scope, open, source, session);
      return found(await StaffAttendance.findOne({ ...missedToday, branchId: scope.branchId }).sort('-autoClosedAt').session(session).lean(),
        'Chưa có ca đang mở để check-out.');
    });
  }

  @Get('staff-clock/photo')
  @Header('Cache-Control', 'private, no-store')
  async ownPhoto(@Req() req: Request, @Param() route: Route) {
    const { scope, membership } = await access(req, route.tenantId, route.branchId, 'staff.clock');
    return staffAvatarImage(scope.tenantId, membership._id);
  }

  @Post('staff-clock/photo')
  @UseInterceptors(FileInterceptor('image', { limits: { ...productImageLimits, fields: 0 } }))
  async setOwnPhoto(@Req() req: Request, @Param() route: Route, @UploadedFile() file?: { buffer: Buffer }) {
    verifyOrigin(req);
    const avatar = readProductImage(file);
    if (!avatar) throw new BadRequestException('Hãy chọn ảnh đại diện của bạn.');
    return transaction(async session => {
      const { scope, membership, actorId } = await access(req, route.tenantId, route.branchId, 'staff.schedule', session);
      const worker = await staffEmployee(scope, membership._id, session);
      if (worker.photoVersion && membership.role !== 'OWNER') {
        throw new ForbiddenException('Ảnh đại diện đã có. Hãy nhờ quản lý cập nhật trong Hồ sơ nhân viên.');
      }
      await saveStaffIdentity(scope, membership._id, { avatar, documents: [] }, session);
      await Membership.updateOne({ _id: membership._id, tenantId: scope.tenantId }, { $set: { staffAvatarVersion: avatar.version } }, { session });
      await logChange(scope, actorId, 'STAFF_UPDATE_OWN_AVATAR', membership._id, session);
      return { photoVersion: avatar.version };
    });
  }

  @Post('staff-clock/check-in')
  async checkIn(@Req() req: Request, @Param() route: Route, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const { employeeId, photoVersion } = read(z.object({ employeeId: objectId.optional(), photoVersion: photoVersionInput.optional() }).strict(), body ?? {});
    if (photoVersion) verifyOrigin(req);
    const permission = employeeId || !photoVersion ? 'staff.schedule' : 'staff.clock';
    const { scope, actorId } = await access(req, route.tenantId, route.branchId, permission);
    return idempotent(scope, 'STAFF_CHECK_IN', key, { actorId, employeeId, photoVersion }, async session => {
      const { membership } = await access(req, route.tenantId, route.branchId, permission, session);
      const worker = await staffEmployee(scope, employeeId ?? String(membership._id), session);
      return clockIn(scope, worker, { at: new Date(), method: clockMethod(worker.photoVersion, photoVersion), actorId }, session);
    });
  }

  @Post('staff-clock/:id/check-out')
  async checkOut(@Req() req: Request, @Param() route: Route, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const id = read(objectId, route.id);
    const { reason, employeeId, photoVersion } = read(z.object({ reason: label.optional(), employeeId: objectId.optional(),
      photoVersion: photoVersionInput.optional() }).strict().refine(input => (!input.employeeId || !!input.photoVersion) &&
        (!input.reason || !input.photoVersion)), body ?? {});
    if (photoVersion) verifyOrigin(req);
    const permission = employeeId || !photoVersion ? 'staff.schedule' : 'staff.clock';
    const { scope, actorId } = await access(req, route.tenantId, route.branchId, permission);
    return idempotent(scope, 'STAFF_CHECK_OUT', key, { actorId, id, reason, employeeId, photoVersion }, async session => {
      const { membership } = await access(req, route.tenantId, route.branchId, permission, session);
      const item = found(await StaffAttendance.findOne({ ...scope, _id: id, status: 'OPEN' }).session(session), 'Không tìm thấy lượt chấm công đang mở.');
      if (!reason && !item.membershipId.equals(employeeId ?? membership._id)) throw new ForbiddenException();
      const worker = photoVersion ? await staffEmployee(scope, item.membershipId, session) : undefined;
      return clockOut(scope, item, { at: new Date(), method: clockMethod(worker?.photoVersion, photoVersion), actorId }, session, reason);
    });
  }
}
