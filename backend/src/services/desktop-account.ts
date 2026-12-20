import { BadGatewayException, ConflictException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { hash, verify } from 'argon2';
import mongoose from 'mongoose';
import { z } from 'zod';
import { transaction } from '../config/db';
import { User } from '../models';
import { isDuplicate } from '../utils/db';
import { accountEmail, accountPassword, accountPhone, label, objectId } from '../validators/common';
import { desktopBindingCollection, type DesktopBinding } from './desktop-mode';

const officialOrigin = 'https://juee-pos-web.onrender.com';
const cloudOrigin = process.env.NODE_ENV === 'test' ? process.env.JUEE_TEST_CLOUD_ORIGIN || officialOrigin : officialOrigin;
export const desktopCredentials = z.union([
  z.object({ phone: accountPhone, password: accountPassword }).strict(),
  z.object({ email: accountEmail, password: accountPassword }).strict(),
]);
type Credentials = z.infer<typeof desktopCredentials>;
const profile = z.object({ id: objectId, name: label, phone: accountPhone.optional(), email: accountEmail.optional() });
type Profile = z.infer<typeof profile>;
type CloudOptions = { method?: 'POST' | 'GET' | 'HEAD'; token?: string; data?: unknown; archive?: Blob; backupBase?: string; timeout?: number };
export type DesktopCloudAccount = { account: Profile; token: string; close: () => void };

export async function desktopCloudRequest(path: string, options: CloudOptions = {}) {
  const { method = 'GET', token, data, archive, backupBase, timeout = 45_000 } = options;
  let response: Response;
  try {
    response = await fetch(cloudOrigin + '/api/v1' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Origin: cloudOrigin, ...(token && { Authorization: 'Bearer ' + token }),
        ...(data !== undefined && { 'Content-Type': 'application/json' }),
        ...(archive && { 'Content-Type': 'application/octet-stream', 'X-Juee-Backup-Base': backupBase! }) },
      body: archive ?? (data === undefined ? undefined : JSON.stringify(data)),
    });
  } catch {
    throw new ServiceUnavailableException('Cần kết nối Internet để dùng tài khoản và sao lưu cloud JUEE POS.');
  }
  if (!response.ok) {
    if (response.status >= 500) throw new ServiceUnavailableException('Máy chủ cloud JUEE POS chưa phản hồi. Vui lòng thử lại.');
    const body = await response.json().catch(() => null);
    const message = typeof body?.message === 'string' ? body.message : 'Yêu cầu cloud chưa thành công.';
    throw new HttpException(message, response.status);
  }
  return response;
}

type CounterCredentials = { username: string; password: string };

async function verifiedCloudSession<T>(credentials: Credentials | CounterCredentials, schema: z.ZodType<T>) {
  const login = await desktopCloudRequest('/auth/login', { method: 'POST', data: credentials });
  const result = z.object({ accessToken: z.string().min(1).max(8192) }).safeParse(await login.json().catch(() => null));
  if (!result.success) throw new BadGatewayException('Máy chủ cloud trả về phiên đăng nhập không hợp lệ.');
  const token = result.data.accessToken;
  const close = () => { void desktopCloudRequest('/auth/logout', { method: 'POST', token, timeout: 5000 }).catch(() => {}); };
  try {
    const account = await desktopCloudRequest('/auth/me', { token });
    const parsed = schema.safeParse(await account.json().catch(() => null));
    if (!parsed.success) throw new BadGatewayException('Không đọc được tài khoản JUEE POS trên cloud.');
    return { account: parsed.data, token, close };
  } catch (cause) {
    close();
    throw cause;
  }
}

export function openDesktopCloudAccount(credentials: Credentials): Promise<DesktopCloudAccount> {
  return verifiedCloudSession(credentials, profile);
}

// Verify the branch on the web without binding the desktop to a cashier or caching a password.
export async function desktopCounter(credentials: CounterCredentials) {
  const verified = await verifiedCloudSession(credentials, z.object({
    id: objectId, counterOnly: z.literal(true), staffMode: z.object({ tenantId: objectId, branchId: objectId }),
  }));
  verified.close();
  return verified.account;
}

export async function withDesktopCloudAccount<T>(credentials: Credentials, use: (user: Profile, token: string) => Promise<T>) {
  const cloud = await openDesktopCloudAccount(credentials);
  try {
    return await use(cloud.account, cloud.token);
  } finally {
    cloud.close();
  }
}

export function desktopBindings(db = mongoose.connection.db!) {
  return db.collection<DesktopBinding>(desktopBindingCollection);
}

export async function findDesktopCloudUser(account: Profile, password: string) {
  const passwordHash = await hash(password);
  try {
    return await transaction(async session => {
      const bindings = desktopBindings();
      const binding = await bindings.findOne({ _id: 'owner' }, { session });
      let localId = binding?.localId;
      if (binding && binding.cloudId !== account.id) {
        throw new ConflictException('Dữ liệu trên máy này đã liên kết với tài khoản JUEE POS khác.');
      }
      if (!binding) {
        const contacts = [...(account.phone ? [{ registrationPhone: account.phone }] : []),
          ...(account.email ? [{ email: account.email }] : [])];
        const legacy = contacts.length ? await User.findOne({ $or: contacts }).session(session) : null;
        if (await User.exists({ _id: { $ne: legacy?._id ?? null }, managedByTenantId: null }).session(session) ||
            (legacy && (!legacy.passwordHash || legacy.locked || !await verify(legacy.passwordHash, password)))) {
          throw new ConflictException('Không thể tự liên kết dữ liệu cũ. Hãy dùng tài khoản có cùng số điện thoại và mật khẩu với bản cài trước.');
        }
        if (legacy) localId = legacy.id;
        else {
          const user = await User.insertOne({ name: account.name, registrationPhone: account.phone, email: account.email, passwordHash }, { session });
          localId = user.id;
        }
        await bindings.insertOne({ _id: 'owner', cloudId: account.id, localId }, { session });
      }
      const local = await User.findOneAndUpdate({ _id: localId, locked: { $ne: true } },
        { $set: { name: account.name, passwordHash, ...(account.phone && { registrationPhone: account.phone }),
          ...(account.email && { email: account.email }) } }, { session, returnDocument: 'after' });
      if (!local) throw new ConflictException('Không tìm thấy tài khoản đã liên kết trên máy.');
      return local;
    });
  } catch (cause) {
    if (isDuplicate(cause)) throw new ConflictException('Dữ liệu trên máy vừa được liên kết. Hãy thử đăng nhập lại.');
    throw cause;
  }
}
