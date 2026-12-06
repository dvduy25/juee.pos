import { Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common';
import { transaction } from '../config/db';
import { StaffAttendance } from '../models';
import { facilityToday } from './membership-plans';
import { closeMissedCheckout } from './staff-attendance';

@Injectable()
export class StaffAutoCheckout implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(StaffAutoCheckout.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  onApplicationBootstrap() {
    const run = () => {
      if (this.running) return;
      this.running = this.closeExpired().catch(error => this.logger.error('Unable to check for expired attendance.', error))
        .finally(() => { this.running = undefined; });
    };
    run();
    this.timer = setInterval(run, 60_000);
    this.timer.unref();
  }

  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }

  private async closeExpired(now = new Date()) {
    const midnight = new Date(`${facilityToday(+now)}T00:00:00+07:00`);
    const candidates = await StaffAttendance.find({ status: 'OPEN', checkedInAt: { $lte: now }, $and: [
      { $or: [{ scheduledStartsAt: { $lt: midnight } }, { scheduledStartsAt: null, checkedInAt: { $lt: midnight } }] },
      { $or: [{ scheduledEndsAt: null }, { scheduledEndsAt: { $lte: now } }] },
    ] }).select('_id').sort('checkedInAt').limit(200).lean();
    for (const { _id } of candidates) {
      try {
        await transaction(async session => {
          const item = await StaffAttendance.findOne({ _id, status: 'OPEN' }).session(session);
          if (item) await closeMissedCheckout(item, now, session);
        });
      } catch (error) { this.logger.error('Unable to close an expired attendance record.', error); }
    }
  }
}
