import { BadRequestException, ConflictException, Controller, Delete, Get, Headers, Param, Patch, Post, Req,
  StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import sharp from 'sharp';
import { transaction } from '../config/db';
import { verifyOrigin } from '../middleware/auth';
import { access, assertRestaurantMode } from '../middleware/business-access';
import { BranchMenuPhoto } from '../models';
import { scopedRoute } from '../routes/branch';
import { productImageLimits, readProductImage } from '../services/product-image';
import { idempotent } from '../services/sales';
import { found } from '../utils/db';
import { objectId, read } from '../validators/common';
import { z } from 'zod';

type Route = { tenantId: string; branchId: string };
type PhotoRoute = Route & { id: string; version: string };
type Upload = { buffer: Buffer };
const maxMenuPhotos = 20;
const versionInput = z.string().regex(/^[a-f0-9]{32}$/);
const uploadLimits = { ...productImageLimits, fields: 0 };

function photoId(route: PhotoRoute) {
  return { _id: read(objectId, route.id), version: read(versionInput, route.version) };
}

async function prepareMenuPhoto(file?: Upload) {
  const image = readProductImage(file);
  if (!image) throw new BadRequestException('Hãy chọn ảnh menu.');
  try {
    const bytes = await sharp(image.bytes, { limitInputPixels: 32_000_000 }).rotate()
      .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    return { bytes, version: image.version, digest: createHash('sha256').update(image.bytes).digest('hex') };
  } catch {
    throw new BadRequestException('Không đọc được ảnh menu hoặc ảnh có độ phân giải quá lớn.');
  }
}

@Controller(`${scopedRoute}/menu-photos`)
export class MenuPhotosController {
  @Get()
  async list(@Req() req: Request, @Param() route: Route) {
    const { scope, branch } = await access(req, route.tenantId, route.branchId, 'tables.serve');
    assertRestaurantMode(branch.mode);
    return BranchMenuPhoto.find(scope).select('version').sort('createdAt _id').limit(maxMenuPhotos).lean();
  }

  @Get(':id/:version')
  async image(@Req() req: Request, @Param() route: PhotoRoute) {
    const { scope, branch } = await access(req, route.tenantId, route.branchId, 'tables.serve');
    assertRestaurantMode(branch.mode);
    const photo = found(await BranchMenuPhoto.findOne({ ...scope, ...photoId(route) }).select('+bytes'), 'Không tìm thấy ảnh menu.');
    return new StreamableFile(photo.bytes, { type: 'image/webp', length: photo.bytes.length });
  }

  @Post()
  @UseInterceptors(FileInterceptor('image', { limits: uploadLimits }))
  async add(@Req() req: Request, @Param() route: Route, @UploadedFile() file?: Upload, @Headers('idempotency-key') key?: string) {
    verifyOrigin(req);
    const { scope, branch, actorId } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write');
    assertRestaurantMode(branch.mode);
    const { bytes, version, digest } = await prepareMenuPhoto(file);
    return idempotent(scope, 'MENU_PHOTO_ADD', key, { actorId, digest }, async session => {
      const current = await access(req, route.tenantId, route.branchId, 'catalog.branch-write', session);
      assertRestaurantMode(current.branch.mode);
      if (await BranchMenuPhoto.countDocuments(scope).session(session) >= maxMenuPhotos) {
        throw new ConflictException('Mỗi chi nhánh lưu tối đa 20 ảnh menu.');
      }
      const photo = await BranchMenuPhoto.insertOne({ ...scope, version, bytes }, { session });
      return { id: String(photo._id), version };
    });
  }

  @Patch(':id/:version')
  @UseInterceptors(FileInterceptor('image', { limits: uploadLimits }))
  async replace(@Req() req: Request, @Param() route: PhotoRoute, @UploadedFile() file?: Upload) {
    verifyOrigin(req);
    const lookup = photoId(route);
    const { branch } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write');
    assertRestaurantMode(branch.mode);
    const { bytes, version } = await prepareMenuPhoto(file);
    return transaction(async session => {
      const { scope, branch } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write', session);
      assertRestaurantMode(branch.mode);
      const photo = found(await BranchMenuPhoto.findOneAndUpdate({ ...scope, ...lookup }, { $set: { bytes, version } },
        { session, returnDocument: 'after' }).select('version').lean(), 'Ảnh menu đã thay đổi. Hãy tải lại danh sách.');
      return { id: String(photo._id), version: photo.version };
    });
  }

  @Delete(':id/:version')
  async remove(@Req() req: Request, @Param() route: PhotoRoute) {
    verifyOrigin(req);
    const lookup = photoId(route);
    return transaction(async session => {
      const { scope, branch } = await access(req, route.tenantId, route.branchId, 'catalog.branch-write', session);
      assertRestaurantMode(branch.mode);
      const photo = found(await BranchMenuPhoto.findOneAndDelete({ ...scope, ...lookup }, { session }).select('_id').lean(),
        'Ảnh menu đã thay đổi. Hãy tải lại danh sách.');
      return { id: String(photo._id) };
    });
  }
}
