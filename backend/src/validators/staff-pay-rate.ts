import { z } from 'zod';
import { staffPayUnits } from '../models';
import { isStayDate } from '../services/hotel-stays';
import { objectId } from './common';
import { amount } from './sales';

export const payrollDay = z.string().refine(value => value >= '1970-01-01' && isStayDate(value), 'Ngày không hợp lệ.');
const rateFields = z.object({ effectiveOn: payrollDay, unit: z.enum(staffPayUnits), rate: amount, overtimeRate: amount,
  shiftMinutes: z.number().int().min(1).max(1440).optional() }).strict();
const hasValidShiftMinutes = (input: z.output<typeof rateFields>) => input.unit === 'SHIFT' || input.shiftMinutes === undefined;
const shiftMinutesError = 'Chỉ cài số giờ một ca khi trả lương theo ca.';

export const payRateInput = rateFields.refine(hasValidShiftMinutes, shiftMinutesError);
export const profilePayRateInput = rateFields.extend({ branchId: objectId }).refine(hasValidShiftMinutes, shiftMinutesError);
export type PayRateInput = z.output<typeof payRateInput>;
export type ProfilePayRateInput = z.output<typeof profilePayRateInput>;
