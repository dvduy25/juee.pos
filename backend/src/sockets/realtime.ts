import { Controller, Get, Header, Headers, Param, Query, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { access, assertRestaurantMode } from '../middleware/business-access';
import { mongoId } from '../utils/db';
import { objectId, read } from '../validators/common';
import { BookingRequest, OutboxEvent } from '../models';
import { scopedRoute } from '../routes/branch';

@Controller(scopedRoute)
export class RealtimeController {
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
    @Headers('last-event-id') rawId?: string,
  ) {
    const view = read(z.enum(['kitchen', 'service']).default('kitchen'), rawView);
    const authenticate = async () => {
      const { scope, branch } = await access(req, route.tenantId, route.branchId, view === 'service' ? 'kitchen.serve' : 'kitchen.work');
      assertRestaurantMode(branch.mode);
      return scope;
    };
    const scope = await authenticate();
    const start = objectId.safeParse(rawId);
    let cursor = start.success ? mongoId(start.data) :
      (await OutboxEvent.findOne(scope).sort('-_id').select('_id').lean())?._id;
    if (res.destroyed) return;
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('event: sync\ndata: {}\n\n');
    let busy = false;
    let closed = false;
    let authorizedUntil = Date.now() + 5000;
    const tick = setInterval(async () => {
      if (busy || closed) return;
      busy = true;
      try {
        if (Date.now() >= authorizedUntil) {
          await authenticate();
          authorizedUntil = Date.now() + 5000;
          if (!closed) res.write(': connected\n\n');
        }
        const changes = await OutboxEvent.find({
          ...scope, type: { $in: ['order.accepted', 'order.cancelled', 'kitchen.updated'] },
          ...(cursor ? { _id: { $gt: cursor } } : {}),
        }).sort('_id').limit(100).select('type').lean();
        for (const change of changes) {
          if (closed) break;
          cursor = change._id;
          if (!res.write(`id: ${cursor}\nevent: sync\ndata: {}\n\n`)) {
            res.end();
            break;
          }
        }
      } catch {
        if (!closed) res.end();
      } finally { busy = false; }
    }, 1500);
    const timeout = setTimeout(() => res.end(), 55000);
    res.on('close', () => {
      closed = true;
      clearInterval(tick);
      clearTimeout(timeout);
    });
  }
}
