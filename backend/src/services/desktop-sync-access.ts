import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { PlatformGrant, User } from '../models';
import { activateRetailScopes, ownedRetailScopes } from './desktop-retail-sync';
import { enableSaleScopes, saleScopeId } from './desktop-sales-journal';

type Grant = { _id: string; ownerId: string; digest: string; passwordVersion: string };

export const retailSyncToken = /^juee_sync_[a-f0-9]{24}_[a-f0-9]{64}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const grants = () => mongoose.connection.db!.collection<Grant>('DesktopRetailGrant');

export async function createRetailSyncGrant(ownerId: string, includeRestaurants = false) {
  const user = await User.findById(ownerId).select('passwordHash').lean();
  const scopes = await ownedRetailScopes(ownerId);
  const restaurantScopes = includeRestaurants ? await ownedRetailScopes(ownerId, 'restaurant') : [];
  if (!user?.passwordHash || (!scopes.length && !restaurantScopes.length)) throw new ForbiddenException('Tài khoản chưa có chi nhánh phù hợp trên web để đồng bộ.');
  await activateRetailScopes(scopes);
  await enableSaleScopes(restaurantScopes.map(scope => saleScopeId(scope, 'restaurant')));
  const id = randomBytes(12).toString('hex');
  const token = 'juee_sync_' + id + '_' + randomBytes(32).toString('hex');
  await grants().insertOne({ _id: id, ownerId, digest: digest(token), passwordVersion: digest(user.passwordHash) });
  return { token, scopes, ...(includeRestaurants && { restaurantScopes }) };
}

export async function requireRetailSyncGrant(token: string, revokeOnly: boolean) {
  const grant = await grants().findOne({ _id: token.split('_')[2]!, digest: digest(token) });
  if (!grant) throw new UnauthorizedException();
  if (!revokeOnly) {
    const user = await User.findOne({ _id: grant.ownerId, locked: { $ne: true } }).select('passwordHash').lean();
    if (!user?.passwordHash || digest(user.passwordHash) !== grant.passwordVersion || await PlatformGrant.exists({ userId: grant.ownerId })) {
      throw new UnauthorizedException('Hãy xác thực lại quyền đồng bộ.');
    }
  }
  return grant;
}

export async function revokeRetailSyncGrant(grant: Grant) {
  await grants().deleteOne({ _id: grant._id, digest: grant.digest });
}
