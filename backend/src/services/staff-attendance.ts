import { ConflictException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import { logChange, type Scope } from '../middleware/business-access';
import { Membership, StaffAttendance, StaffIdentity, StaffSchedule, User, type staffDeviceMethods } from '../models';
import { found, mongoId } from '../utils/db';
import { facilityToday, shiftDays } from './membership-plans';

export async function staffEmployee(scope: Scope, membershipId: string | Types.ObjectId, session?: ClientSession) {
  const member = found(await Membership.findOne({ tenantId: scope.tenantId, _id: membershipId, disabled: { $ne: true }, archivedAt: null,
    $or: [{ role: 'OWNER' }, { branchIds: scope.branchId }] }).session(session ?? null).lean(), 'Không tìm thấy nhân viên đang làm việc tại chi nhánh.');
  const user = !member.staffName && member.userId ? await User.findById(member.userId).select('name').session(session ?? null).lean() : null;
  const identity = !member.staffAvatarVersion ? await StaffIdentity.findOne({ tenantId: scope.tenantId, membershipId: member._id })
    .select('avatar.version').session(session ?? null).lean() : null;
  return { memberId: member._id, staffName: member.staffName ?? user?.name ?? 'Nhân viên', scheduleType: member.scheduleType,
    photoVersion: member.staffAvatarVersion || identity?.avatar?.version };
}

type Source = { at: Date; actorId?: string; method: 'MANUAL' | typeof staffDeviceMethods[number]; deviceId?: Types.ObjectId };
export type OpenAttendance = NonNullable<Awaited<ReturnType<typeof findOpenAttendance>>>;

export function resolveStaffPunch(requested: 'AUTO' | 'IN' | 'OUT', at: Date,
  last?: { at: Date; open: boolean; sameBranch: boolean } | null) {
  if (last && at < last.at) throw new ConflictException('Lượt chấm công đến sai thứ tự. Hãy gửi từng lượt theo thứ tự thời gian.');
  const previousDirection = last?.open ? 'IN' : 'OUT';
  if (last?.sameBranch && +at - +last.at < 60_000 && (requested === 'AUTO' || requested === previousDirection)) {
    return { direction: previousDirection, duplicate: true } as const;
  }
  const automatic = last?.open ? 'OUT' : 'IN';
  return { direction: requested === 'AUTO' ? automatic : requested, duplicate: false } as const;
}

export function findOpenAttendance(tenantId: Types.ObjectId, membershipId: Types.ObjectId, session: ClientSession) {
  return StaffAttendance.findOne({ tenantId, membershipId, status: 'OPEN' }).session(session).exec();
}

export function missedCheckoutDeadline(item: { checkedInAt: Date; scheduledStartsAt?: Date | null; scheduledEndsAt?: Date | null }) {
  const workDay = facilityToday(+(item.scheduledStartsAt ?? item.checkedInAt));
  const midnight = new Date(`${shiftDays(workDay, 1)}T00:00:00+07:00`);
  return item.scheduledEndsAt && item.scheduledEndsAt > midnight ? item.scheduledEndsAt : midnight;
}

export async function closeMissedCheckout(item: OpenAttendance, now: Date, session: ClientSession) {
  if (item.status !== 'OPEN') return false;
  const deadline = missedCheckoutDeadline(item);
  if (deadline > now) return false;
  const checkedOutAt = item.scheduledEndsAt && item.scheduledEndsAt >= item.checkedInAt ? item.scheduledEndsAt : deadline;
  item.set({ checkedOutAt, status: 'CLOSED', autoClosedAt: deadline });
  await item.save({ session });
  await logChange({ tenantId: item.tenantId, branchId: item.branchId }, undefined, 'STAFF_CHECK_OUT_AUTOMATIC', item._id,
    session, { checkedOutAt, deadline });
  return true;
}

export async function clockIn(scope: Scope, worker: Awaited<ReturnType<typeof staffEmployee>>, source: Source, session: ClientSession) {
  const { memberId: membershipId, staffName } = worker;
  const previous = await findOpenAttendance(scope.tenantId, membershipId, session);
  if (previous && !await closeMissedCheckout(previous, source.at, session)) {
    throw new ConflictException('Nhân viên đang có lượt check-in chưa check-out.');
  }
  const schedule = await StaffSchedule.findOne({ ...scope, membershipId, canceledAt: null,
    startsAt: { $lte: new Date(+source.at + 30 * 60_000) }, endsAt: { $gt: source.at } })
    .sort('startsAt _id').session(session).lean();
  if (schedule?.leaveAt) throw new ConflictException('Ca đã được ghi nghỉ làm. Hãy bỏ trạng thái nghỉ trước khi check-in.');
  if (schedule && await StaffAttendance.exists({ ...scope, scheduleId: schedule._id, payrollPaymentId: { $type: 'objectId' } }).session(session)) {
    throw new ConflictException('Ca này đã trả lương.');
  }
  const item = await StaffAttendance.insertOne({ ...scope, membershipId, staffName, checkedInAt: source.at, status: 'OPEN',
    checkInMethod: source.method, checkInDeviceId: source.deviceId,
    ...(source.method === 'FACE' && !source.deviceId && { cameraReview: 'PENDING' }),
    ...(schedule && { scheduleId: schedule._id, scheduleTitle: schedule.title, scheduledStartsAt: schedule.startsAt,
      scheduledEndsAt: schedule.endsAt, scheduledKind: schedule.kind, scheduledTargetMinutes: schedule.targetMinutes }),
  }, { session });
  await logChange(scope, source.actorId, 'STAFF_CHECK_IN', item._id, session, { scheduleId: schedule?._id, deviceId: source.deviceId });
  return item.toObject();
}

export async function clockOut(scope: Scope, item: OpenAttendance, source: Source, session: ClientSession, reason?: string) {
  if (!item.branchId.equals(scope.branchId)) throw new ConflictException('Hãy check-out tại chi nhánh đã check-in.');
  if (source.at < item.checkedInAt) throw new ConflictException('Giờ ra phải sau hoặc bằng giờ vào.');
  if (item.autoClosedAt && (item.payrollPaymentId || source.at >= item.autoClosedAt)) {
    throw new ConflictException('Lượt chấm công đã được đóng tự động.');
  }
  if (await closeMissedCheckout(item, source.at, session)) return item.toObject();
  if ((item.outsideOvertimeMinutes ?? 0) > Math.floor((+source.at - +item.checkedInAt) / 60_000)) {
    item.outsideOvertimeMinutes = undefined;
  }
  item.set({ checkedOutAt: source.at, closedBy: source.actorId && mongoId(source.actorId), status: 'CLOSED', closeReason: reason,
    checkOutMethod: source.method, checkOutDeviceId: source.deviceId, autoClosedAt: undefined,
    ...(source.method === 'FACE' && !source.deviceId && { cameraReview: 'PENDING', cameraReviewedAt: undefined, cameraReviewedBy: undefined }),
  });
  await item.save({ session });
  await logChange(scope, source.actorId, 'STAFF_CHECK_OUT', item._id, session, { reason, deviceId: source.deviceId });
  return item.toObject();
}
