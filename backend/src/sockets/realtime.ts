import { Controller, Get, Header, Param, Query, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { access, allows, assertRestaurantMode, type Scope } from '../middleware/business-access';
import { read } from '../validators/common';
import { BookingRequest, FacilityMember, KitchenTicket, Order, OutboxEvent, Shift, TableSession, WarehouseItem, memberBranchModes, tableBranchModes } from '../models';
import { scopedRoute } from '../routes/branch';
import { expiringMemberships, facilityToday, shiftDays } from '../services/membership-plans';
import { stockAlertFilters } from '../services/stock-lots';

type KitchenSubscriber = { changed: (id: string) => void; close: () => void };
type KitchenFeed = { timer: NodeJS.Timeout; subscribers: Set<KitchenSubscriber> };
const kitchenFeeds = new Map<string, KitchenFeed>();
const kitchenEvents = ['order.accepted', 'order.cancelled', 'kitchen.updated'];

function subscribeToKitchen(scope: Scope, subscriber: KitchenSubscriber) {
  const key = `${scope.tenantId}/${scope.branchId}`;
  let feed = kitchenFeeds.get(key);
  if (!feed) {
    const subscribers = new Set<KitchenSubscriber>();
    let seen = new Set<string>();
    let reading = false;
    const timer = setInterval(async () => {
      if (reading || !subscribers.size) return;
      reading = true;
      try {
        // The overlap catches events committed by another process after an earlier poll.
        const cutoff = Types.ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 10);
        const recent = await OutboxEvent.find({ ...scope, _id: { $gte: cutoff }, type: { $in: kitchenEvents } })
          .sort('-createdAt -_id').limit(100).select('_id').lean();
        const ids = recent.map(event => event._id.toHexString());
        const latest = ids.find(id => !seen.has(id));
        seen = new Set(ids);
        if (latest) {
          // Each notification invalidates the current view, so one notification covers the entire batch.
          for (const listener of subscribers) listener.changed(latest);
        }
      } catch {
        for (const listener of subscribers) listener.close();
      } finally { reading = false; }
    }, 1500).unref();
    feed = { timer, subscribers };
    kitchenFeeds.set(key, feed);
  }
  const { timer, subscribers } = feed;
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
    if (!subscribers.size) {
      clearInterval(timer);
      kitchenFeeds.delete(key);
    }
  };
}

@Controller(scopedRoute)
export class RealtimeController {
  @Get('daily-tasks')
  @Header('Cache-Control', 'no-store')
  async tasks(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }) {
    const { scope, branch, membership: { role } } = await access(req, route.tenantId, route.branchId, 'tasks.read');
    const tables = tableBranchModes.includes(branch.mode);
    const today = facilityToday();
    const stock = stockAlertFilters(today, shiftDays(today, 7));
    const tasks = {
      bookings: allows(role, 'bookings.serve') ? BookingRequest.countDocuments({ ...scope, status: 'PENDING' }) : undefined,
      qr: tables && allows(role, 'tables.serve') ? Order.countDocuments({ ...scope, source: 'QR', status: 'PLACED', billId: null }) : undefined,
      checkout: tables && allows(role, 'tables.serve') ? TableSession.countDocuments({ ...scope, status: 'OPEN', takeaway: { $ne: true },
        paymentRequestedAt: { $type: 'date' }, checkoutBillId: null }) : undefined,
      kitchen: tables && allows(role, 'kitchen.serve') ? KitchenTicket.countDocuments({ ...scope, 'items.status': { $in: ['NEW', 'COOKING', 'READY'] } }) : undefined,
      stockLow: allows(role, 'warehouse.read') ? WarehouseItem.countDocuments({ ...scope, ...stock.LOW }) : undefined,
      stockExpiry: allows(role, 'warehouse.read') ? WarehouseItem.countDocuments({ ...scope, ...stock.SOON }) : undefined,
      members: memberBranchModes.includes(branch.mode) && allows(role, 'members.read') ?
        FacilityMember.countDocuments({ ...scope, ...expiringMemberships(today) }) : undefined,
      shift: allows(role, 'registers.manage') ? Shift.countDocuments({ ...scope, status: 'CLOSED', cashDifference: { $exists: true, $nin: [null, 0] },
        confirmedAt: null }) : undefined,
    };
    return Object.fromEntries(await Promise.all(Object.entries(tasks).map(async ([kind, pending]) => [kind, await pending])));
  }

  @Get('customer-activity')
  @Header('Cache-Control', 'no-store')
  async customerActivity(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }, @Query('view') rawView?: string,
    @Query('billRequests') rawBillRequests?: string) {
    const view = read(z.enum(['kitchen', 'service']).default('service'), rawView);
    const billRequests = read(z.literal('1').optional(), rawBillRequests);
    const kitchen = view === 'kitchen';
    const { scope, branch } = await access(req, route.tenantId, route.branchId, kitchen ? 'kitchen.work' : 'bookings.serve');
    if (kitchen) assertRestaurantMode(branch.mode);
    const earliest = Types.ObjectId.createFromTime(Math.floor((Date.now() - 30 * 60_000) / 1000));
    const types = kitchen ? ['order.qr.kitchen'] : ['booking.created', 'order.qr.created'];
    // Older dashboards only have labels for the original notification types.
    if (!kitchen && billRequests) types.push('table.payment.requested');
    const [events, pendingBookings] = await Promise.all([
      OutboxEvent.find({ ...scope, _id: { $gt: earliest }, type: { $in: types } }).select('type resourceId').sort('-_id').limit(50).lean(),
      kitchen ? 0 : BookingRequest.countDocuments({ ...scope, status: 'PENDING' }),
    ]);
    return { events, pendingBookings };
  }

  @Get('kitchen/stream')
  async kitchen(
    @Req() req: Request, @Res() res: Response,
    @Param() route: { tenantId: string; branchId: string },
    @Query('view') rawView?: string,
  ) {
    const view = read(z.enum(['kitchen', 'service']).default('kitchen'), rawView);
    const authenticate = async () => {
      const { scope, branch } = await access(req, route.tenantId, route.branchId, view === 'service' ? 'kitchen.serve' : 'kitchen.work');
      assertRestaurantMode(branch.mode);
      return scope;
    };
    const scope = await authenticate();
    if (res.destroyed) return;
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    let closed = false;
    let checking = false;
    let pendingId: string | undefined;
    let authorizedUntil = Date.now() + 5000;
    const end = () => { if (!closed && !res.writableEnded) res.end(); };
    const flush = async () => {
      if (checking || closed || res.writableEnded) return;
      checking = true;
      try {
        if (Date.now() >= authorizedUntil) {
          await authenticate();
          authorizedUntil = Date.now() + 5000;
        }
        if (closed || res.writableEnded) return;
        const message = pendingId ? `id: ${pendingId}\nevent: sync\ndata: {}\n\n` : ': connected\n\n';
        pendingId = undefined;
        if (!res.write(message)) end();
      } catch { end(); } finally { checking = false; }
    };
    const unsubscribe = subscribeToKitchen(scope, {
      changed: id => { pendingId = id; void flush(); }, close: end,
    });
    const heartbeat = setInterval(() => void flush(), 5000).unref();
    const timeout = setTimeout(end, 55000).unref();
    res.once('close', () => {
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(timeout);
    });
    res.flushHeaders();
    if (!res.write('event: sync\ndata: {}\n\n')) end();
  }
}
