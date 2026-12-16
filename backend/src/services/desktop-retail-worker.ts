import { ConflictException, HttpException, Logger, UnauthorizedException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../config/db';
import { signingSecret } from '../middleware/auth';
import { desktopBindings, desktopCloudRequest } from './desktop-account';
import { desktopDatabase } from './desktop-archives';
import { desktopDataSettings } from './desktop-recovery';
import { retailSyncToken } from './desktop-sync-access';
import {
  authorizeRetailScope, ownedRetailScopes, receiveRetailSale, retailCursorId, retailSale, type RetailSale,
} from './desktop-retail-sync';
import { receiveRestaurantSale, restaurantSale, type RestaurantSale } from './desktop-restaurant-sync';
import { advanceSaleCursor, finishHeldSale, holdSale, heldSaleById, heldSaleQueue, saleCursors, saleEntriesAfter, saleScopeId,
  syncPageSize, syncPosition, syncScope, type HeldSale, type SaleChannel, type SyncDirection, type SyncScope } from './desktop-sales-journal';

const key = () => createHmac('sha256', signingSecret()).update('juee:desktop:retail-sync').digest();
const token = z.string().regex(retailSyncToken);
const receipt = z.object({ accepted: z.literal(true) });
const pullPage = z.object({ entries: z.array(z.object({ position: syncPosition, sale: retailSale })).max(syncPageSize) });
const restaurantPage = z.object({ entries: z.array(z.object({ position: syncPosition, sale: restaurantSale })).max(syncPageSize) });
const scopeError = (cause: unknown) => cause instanceof HttpException && [400, 403, 404, 409, 413].includes(cause.getStatus());
const saleRejected = (cause: unknown): cause is HttpException => cause instanceof HttpException && [400, 409, 413].includes(cause.getStatus());
const waitingForRelatedSale = 'Đơn dùng chung hàng hoặc lượt bàn với đơn đang chờ xử lý.';
type SyncSale = RetailSale | RestaurantSale;
type SyncEntry = { position: number; sale: SyncSale };
type Deliver = (entry: SyncEntry, heldId?: string) => Promise<void>;
type Holds = { pending: boolean; dependencies: Set<string> };

function saleDependencies(sale: SyncSale) {
  const keys = new Set<string>();
  const restaurant = 'orders' in sale;
  const items = restaurant ? sale.orders.flatMap(order => order.items) : sale.items;
  if (restaurant) {
    if (sale.service) keys.add(`service:${sale.service.id}`);
    for (const order of sale.orders) for (const item of order.items) {
      for (const ingredient of item.ingredients ?? []) keys.add(`stock:${ingredient.itemId}`);
      for (const shortage of item.shortages ?? []) keys.add(`stock:${shortage.itemId}`);
    }
  }
  for (const item of items) {
    keys.add(`variant:${item.variantId}`);
    if (item.warehouseItemId) keys.add(`stock:${item.warehouseItemId}`);
    for (const lot of item.stockLots ?? []) keys.add(`stock:${lot.itemId}`);
  }
  return [...keys];
}

function keepOnHold(holds: Holds, dependencies: string[]) {
  holds.pending = true;
  for (const key of dependencies) holds.dependencies.add(key);
}

function protect(secret: string, ownerId: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), nonce);
  cipher.setAAD(Buffer.from(ownerId));
  return Buffer.concat([nonce, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

function unprotect(encrypted: string, ownerId: string) {
  try {
    const bytes = Buffer.from(encrypted, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(ownerId));
    decipher.setAuthTag(bytes.subarray(-16));
    return token.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  } catch {
    throw new UnauthorizedException();
  }
}

async function revoke(secret: string) {
  await desktopCloudRequest('/desktop-cloud/sync/revoke', { token: secret, method: 'POST', timeout: 4000 }).catch(() => {});
}

export class DesktopRetailWorker {
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(DesktopRetailWorker.name);
  private stopped = false;
  busy = false;

  start() {
    const interval = process.env.NODE_ENV === 'test' ? 500 : 20_000;
    this.timer = setInterval(() => this.schedule(), interval).unref();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
  }

  schedule() {
    if (!this.stopped && !this.busy) void this.tick().catch(() => this.logger.warn('Không đọc được trạng thái đồng bộ bán lẻ.'));
  }

  async enable(cloudToken: string, cloudId: string, localId: string) {
    if (this.busy) throw new ConflictException('Đang đồng bộ. Hãy đợi tác vụ hiện tại hoàn tất.');
    this.busy = true;
    try {
      const control = desktopDataSettings();
      const state = await control.findOne({ _id: 'workspace' });
      if (state?.pending) throw new ConflictException('Hãy mở lại ứng dụng để dùng dữ liệu vừa tải.');
      const localScopes = new Set((await ownedRetailScopes(localId)).map(retailCursorId));
      const localRestaurants = new Set((await ownedRetailScopes(localId, 'restaurant')).map(retailCursorId));
      if (!localScopes.size && !localRestaurants.size) throw new ConflictException('Hãy tải dữ liệu chi nhánh từ JUEE POS Web trước khi bật đồng bộ.');
      const response = await desktopCloudRequest('/desktop-cloud/sync/grant', { token: cloudToken, method: 'POST', data: { restaurants: true } });
      const grant = z.object({ token, scopes: z.array(syncScope), restaurantScopes: z.array(syncScope).default([]) }).parse(await response.json());
      try {
        const scopes = grant.scopes.filter(scope => localScopes.has(retailCursorId(scope)));
        const restaurantScopes = grant.restaurantScopes.filter(scope => localRestaurants.has(retailCursorId(scope)));
        if (!scopes.length && !restaurantScopes.length) throw new ConflictException('Chưa có chi nhánh trùng với web. Hãy tải dữ liệu cửa hàng từ web trước.');
        await control.updateOne({ _id: 'workspace' }, {
          $set: { retailSync: { database: desktopDatabase(), cloudId, secret: protect(grant.token, cloudId), scopes, restaurantScopes } },
        }, { upsert: true });
      } catch (cause) {
        await revoke(grant.token);
        throw cause;
      }
      if (state?.retailSync) await this.dropGrant(state.retailSync.secret, state.retailSync.cloudId);
    } finally {
      this.busy = false;
    }
    this.schedule();
  }

  async disable(cloudId: string) {
    if (this.busy) throw new ConflictException('Đang đồng bộ. Hãy đợi tác vụ hiện tại hoàn tất.');
    this.busy = true;
    try {
      const previous = await desktopDataSettings().findOneAndUpdate({ _id: 'workspace', 'retailSync.cloudId': cloudId },
        { $unset: { retailSync: '' } });
      if (previous?.retailSync) await this.dropGrant(previous.retailSync.secret, cloudId);
    } finally {
      this.busy = false;
    }
  }

  private async dropGrant(secret: string, cloudId: string) {
    try {
      await revoke(unprotect(secret, cloudId));
    } catch { /* The credential may already have been replaced. */ }
  }

  private async retryHeld(id: string, direction: SyncDirection, deliver: Deliver) {
    const holds: Holds = { pending: false, dependencies: new Set() };
    let attempted = 0;
    const fields = { dependencies: 1, retryRequested: 1, blockedByEarlier: 1 };
    for await (const item of heldSaleQueue(id, direction).project<Pick<HeldSale, '_id' | 'dependencies' | 'retryRequested' | 'blockedByEarlier'>>(fields)) {
      if ((item.retryRequested || item.blockedByEarlier) && attempted < syncPageSize &&
          !item.dependencies.some(key => holds.dependencies.has(key))) {
        const entry = await heldSaleById<SyncSale>(item._id);
        if (!entry) continue;
        attempted++;
        try {
          await deliver(entry, item._id);
          continue;
        } catch (cause) {
          if (!saleRejected(cause)) throw cause;
          await holdSale(id, direction, entry, item.dependencies, cause.message.slice(0, 500), false);
        }
      }
      keepOnHold(holds, item.dependencies);
    }
    return holds;
  }

  private async transfer(id: string, direction: SyncDirection, entries: SyncEntry[], deliver: Deliver, holds: Holds) {
    for (const entry of entries) {
      const dependencies = saleDependencies(entry.sale);
      const blockedByEarlier = dependencies.some(key => holds.dependencies.has(key));
      let detail = waitingForRelatedSale;
      if (!blockedByEarlier) {
        try {
          await deliver(entry);
          continue;
        } catch (cause) {
          if (!saleRejected(cause)) throw cause;
          detail = cause.message.slice(0, 500);
        }
      }
      await holdSale(id, direction, entry, dependencies, detail, blockedByEarlier);
      keepOnHold(holds, dependencies);
    }
  }

  private async exchange(scope: SyncScope, channel: SaleChannel, localId: string, secret: string) {
    const id = saleScopeId(scope, channel);
    const basePath = '/desktop-cloud/sync' + (channel === 'restaurant' ? '/restaurant' : '');
    const send: Deliver = async (entry, heldId) => {
      const response = await desktopCloudRequest(`${basePath}/push`, { token: secret, method: 'POST', data: { scope, sale: entry.sale }, timeout: 15_000 });
      receipt.parse(await response.json());
      if (heldId) await finishHeldSale(heldId);
      else await advanceSaleCursor(id, 'push', entry.position);
    };
    const receive: Deliver = (entry, heldId) => transaction(async session => {
      const authorized = await authorizeRetailScope(localId, scope, session, true, channel);
      if ('orders' in entry.sale) await receiveRestaurantSale(authorized, localId, entry.sale, session);
      else await receiveRetailSale(authorized, localId, entry.sale, session);
      if (heldId) await finishHeldSale(heldId, session);
      else await advanceSaleCursor(id, 'pull', entry.position, session);
    });

    const cursor = await saleCursors().findOne({ _id: id });
    const outgoing = await this.retryHeld(id, 'push', send);
    await this.transfer(id, 'push', await saleEntriesAfter<SyncSale>(id, cursor?.pushed ?? 0), send, outgoing);

    const incoming = await this.retryHeld(id, 'pull', receive);
    const response = await desktopCloudRequest(`${basePath}/pull`, { token: secret, method: 'POST', data: { scope, after: cursor?.pulled ?? 0 }, timeout: 15_000 });
    const { entries } = (channel === 'restaurant' ? restaurantPage : pullPage).parse(await response.json());
    await this.transfer(id, 'pull', entries, receive, incoming);
    return outgoing.pending || incoming.pending;
  }

  private async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const control = desktopDataSettings();
      const state = await control.findOne({ _id: 'workspace' });
      const config = state?.retailSync;
      if (!config || state.pending || config.database !== desktopDatabase() || config.error === 'permission') return;
      const binding = await desktopBindings().findOne({ _id: 'owner', cloudId: config.cloudId });
      if (!binding) return;
      const update = { _id: 'workspace' as const, 'retailSync.secret': config.secret };
      let error: 'connection' | 'permission' | 'conflict' | undefined;
      let detail: string | undefined;
      try {
        const secret = unprotect(config.secret, config.cloudId);
        const linked = [...config.scopes.map(scope => ({ scope, channel: 'retail' as const })),
          ...(config.restaurantScopes ?? []).map(scope => ({ scope, channel: 'restaurant' as const }))];
        for (const { scope, channel } of linked) {
          if (this.stopped) return;
          try {
            if (await this.exchange(scope, channel, binding.localId, secret)) {
              error = 'conflict';
              detail = 'Có giao dịch cần xử lý trong danh sách đồng bộ.';
            }
          } catch (cause) {
            if (!scopeError(cause)) throw cause;
            error = 'conflict';
            detail = (cause as HttpException).message;
          }
        }
      } catch (cause) {
        const status = cause instanceof HttpException ? cause.getStatus() : 0;
        error = status === 401 || status === 403 ? 'permission' : 'connection';
      }
      if (error) {
        if (config.error !== error || config.detail !== detail) {
          await control.updateOne(update, { $set: { 'retailSync.error': error, 'retailSync.detail': detail ?? '' } });
        }
      } else {
        await control.updateOne(update, { $set: { 'retailSync.syncedAt': new Date() }, $unset: {
          'retailSync.error': '', 'retailSync.detail': '',
        } });
      }
    } finally {
      this.busy = false;
    }
  }
}
