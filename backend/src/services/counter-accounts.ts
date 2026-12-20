import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { hash } from 'argon2';
import type { ClientSession, Types } from 'mongoose';
import { z } from 'zod';
import { User, UserSession } from '../models';
import { accountPassword, counterUsername, objectId } from '../validators/common';
import { localDesktop } from './desktop-mode';
import { mongoId } from '../utils/db';

export const counterAccount = z.object({
  username: counterUsername, branchId: objectId, password: accountPassword.optional(),
}).strict();

type CounterChange = z.output<typeof counterAccount> | null;
type Staff = { userId?: Types.ObjectId | null; counterBranchId?: Types.ObjectId | null };

export async function prepareCounter(change: CounterChange | undefined) {
  if (change === undefined) return;
  if (localDesktop) throw new ForbiddenException('Hãy cấp tài khoản quầy trên JUEE POS Web.');
  if (!change) return null;
  return { counterUsername: change.username, branchId: mongoId(change.branchId),
    passwordHash: change.password ? await hash(change.password) : undefined };
}

// Called only inside the owner's staff transaction. A counter credential is never
// linked by email or phone to a personal account, even if their details coincide.
export async function saveCounter(tenantId: Types.ObjectId, staff: Staff, name: string | null | undefined,
  branches: (string | Types.ObjectId)[], change: PreparedCounter, session: ClientSession) {
  const current = staff.userId && staff.counterBranchId ? staff.userId : undefined;
  if (staff.userId && !current) throw new ConflictException('Hồ sơ đã liên kết với tài khoản khác.');
  if (change && !branches.some(id => change.branchId.equals(id))) throw new BadRequestException('Hãy chọn quầy thuộc chi nhánh làm việc.');
  if (change && !name) throw new BadRequestException('Hãy nhập họ tên nhân viên.');
  if (current) {
    const update = change ? { $set: { name, counterUsername: change.counterUsername,
      ...(change.passwordHash && { passwordHash: change.passwordHash }) } } :
      { $set: { locked: true }, $unset: { counterUsername: 1, passwordHash: 1 } };
    const result = await User.updateOne({ _id: current, managedByTenantId: tenantId, counterUsername: { $type: 'string' } }, update, { session });
    if (!result.matchedCount) throw new ConflictException('Tài khoản quầy đã thay đổi. Hãy tải lại hồ sơ.');
    await UserSession.deleteMany({ userId: current }, { session });
    return current;
  }
  if (!change?.passwordHash) throw new BadRequestException('Hãy nhập mật khẩu cho tài khoản quầy mới.');
  return (await User.insertOne({ name: name!, managedByTenantId: tenantId, counterUsername: change.counterUsername,
    passwordHash: change.passwordHash }, { session }))._id;
}

type PreparedCounter = Exclude<Awaited<ReturnType<typeof prepareCounter>>, undefined>;
