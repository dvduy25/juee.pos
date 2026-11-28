import { BadRequestException, NotFoundException, StreamableFile } from '@nestjs/common';
import sharp from 'sharp';
import type { Scope } from '../middleware/business-access';
import { Branch } from '../models';
import { readProductImage } from './product-image';

export async function readBookingCover(file: { buffer: Buffer } | undefined) {
  const image = readProductImage(file);
  if (!image) throw new BadRequestException('Chọn ảnh bìa đặt trước.');
  try {
    const bytes = await sharp(image.bytes, { limitInputPixels: 32_000_000 }).rotate()
      .resize({ width: 1440, height: 1080, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    return { version: image.version, bytes };
  } catch {
    throw new BadRequestException('Không đọc được ảnh bìa hoặc ảnh có độ phân giải quá lớn.');
  }
}

export function bookingCoverPath(scope: Scope, version?: string | null) {
  return version ? `/api/v1/bookings/${scope.tenantId}/${scope.branchId}/cover/${version}` : undefined;
}

export async function serveBookingCover(scope: Scope, version: string, publicView = false) {
  const branch = await Branch.findOne({ _id: scope.branchId, tenantId: scope.tenantId, bookingCoverVersion: version,
    ...(publicView && { onlineBookingEnabled: true }) }).select('bookingCoverBytes');
  if (!branch?.bookingCoverBytes) throw new NotFoundException();
  return new StreamableFile(branch.bookingCoverBytes, { type: 'image/webp', length: branch.bookingCoverBytes.length });
}
