import type { mongo, Types } from 'mongoose';
import { Branch, Tenant } from '../models';
import { isDuplicate } from '../utils/db';

export function bookingSlug(name: string, fallback: string, suffix?: Types.ObjectId) {
  const cleaned = name.toLowerCase().normalize('NFKD').replace(/đ/g, 'd').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 64).replace(/-+$/, '');
  // Keep old ObjectId-based URLs distinguishable from names that happen to look like an ObjectId.
  const base = /^[a-f0-9]{24}$/.test(cleaned) ? `${fallback}-${cleaned}` : cleaned || fallback;
  return suffix ? `${base}--${suffix}` : base;
}

export async function withUniqueBookingSlug<T>(write: (useSuffix: boolean) => Promise<T>) {
  try {
    return await write(false);
  } catch (error) {
    if (!isDuplicate(error) || (error as mongo.MongoServerError).keyPattern?.bookingSlug !== 1) throw error;
    return write(true);
  }
}

export async function ensureBookingAddresses() {
  await Promise.all([Tenant.createIndexes(), Branch.createIndexes()]);
  for await (const tenant of Tenant.find({ bookingSlug: null }).select('name').sort('_id').lean().cursor()) {
    await withUniqueBookingSlug(async useSuffix => Tenant.updateOne({ _id: tenant._id, bookingSlug: null },
      { $set: { bookingSlug: bookingSlug(tenant.name, 'cua-hang', useSuffix ? tenant._id : undefined) } }, { timestamps: false }));
  }
  for await (const branch of Branch.find({ bookingSlug: null }).select('name').sort('_id').lean().cursor()) {
    await withUniqueBookingSlug(async useSuffix => Branch.updateOne({ _id: branch._id, bookingSlug: null },
      { $set: { bookingSlug: bookingSlug(branch.name, 'chi-nhanh', useSuffix ? branch._id : undefined) } }, { timestamps: false }));
  }
}
