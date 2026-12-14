import mongoose from 'mongoose';
import { Membership, Tenant } from '../models';
import type { DesktopCloudAccount } from './desktop-account';
import { desktopControlDb, type DesktopBackupManifest, type DesktopData } from './desktop-mode';

type RecoveryOffer = {
  cloud: DesktopCloudAccount;
  expiresAt: number;
  timer: NodeJS.Timeout;
  backup?: DesktopBackupManifest;
  webAvailable?: boolean;
};

const offers = new Map<string, RecoveryOffer>();
const lifetime = 5 * 60_000;

export function desktopDataSettings() {
  return mongoose.connection.getClient().db(desktopControlDb).collection<DesktopData>('Datastore');
}

export async function emptyDesktopWorkspace() {
  const [tenant, member] = await Promise.all([Tenant.exists({}), Membership.exists({})]);
  return !tenant && !member;
}

export async function offerDesktopRecovery(sessionId: string, cloud: DesktopCloudAccount) {
  const [empty, settings] = await Promise.all([
    emptyDesktopWorkspace(), desktopDataSettings().findOne({ _id: 'workspace' }),
  ]);
  if (!empty || settings?.pending) return false;
  const timer = setTimeout(() => discardDesktopRecovery(sessionId), lifetime).unref();
  offers.set(sessionId, { cloud, expiresAt: Date.now() + lifetime, timer });
  return true;
}

export function findDesktopRecovery(sessionId: string) {
  const offer = offers.get(sessionId);
  if (offer && offer.expiresAt > Date.now()) return offer;
  discardDesktopRecovery(sessionId);
}

export function discardDesktopRecovery(sessionId: string) {
  const offer = offers.get(sessionId);
  if (!offer) return;
  offers.delete(sessionId);
  clearTimeout(offer.timer);
  offer.cloud.close();
}
