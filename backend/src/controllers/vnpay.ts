import { Body, ConflictException, Controller, Delete, Get, Header, Param, Put, Query, Redirect, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { transaction } from '../config/db';
import { verifyOrigin } from '../middleware/auth';
import { access, logChange } from '../middleware/business-access';
import { Branch, VnpayMerchant } from '../models';
import { callbackUrls, merchantContext, vnpayNotify, vnpayRedirect, vnpayReturnStatus } from '../services/vnpay';
import { encryptVnpaySecret, vnpayEndpoint, vnpayEnvironments, vnpaySetupIssue } from '../services/vnpay-protocol';
import { read } from '../validators/common';

type Route = { tenantId: string; branchId: string };
const settingsRoute = 'tenants/:tenantId/branches/:branchId/vnpay';
const settings = z.object({
  code: z.string().trim().regex(/^[A-Z0-9]{8}$/),
  secret: z.string().trim().regex(/^[!-~]{16,128}$/),
  environment: z.enum(vnpayEnvironments),
}).strict();
const callback = z.record(z.string(), z.string().max(600)).refine(value => Object.keys(value).length <= 30);

@Controller(settingsRoute)
export class VnpaySettingsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async current(@Req() req: Request, @Param() route: Route) {
    const { scope, branch } = await access(req, route.tenantId, route.branchId, 'payments.configure');
    const merchant = branch.vnpayMerchantId && await VnpayMerchant.findOne({ ...scope, _id: branch.vnpayMerchantId }).select('code environment').lean();
    const sandboxAllowed = process.env.NODE_ENV !== 'production';
    const setupIssues = { PRODUCTION: vnpaySetupIssue('PRODUCTION'),
      ...(sandboxAllowed ? { SANDBOX: vnpaySetupIssue('SANDBOX') } : {}) };
    let urls;
    try { urls = callbackUrls(); } catch {}
    return { ...(urls ?? {}), sandboxAllowed, setupIssues, merchant: merchant ?
      { code: merchant.code, environment: merchant.environment } : null };
  }

  @Put()
  async link(@Req() req: Request, @Param() route: Route, @Body() body: unknown) {
    verifyOrigin(req);
    const input = read(settings, body);
    const { scope } = await access(req, route.tenantId, route.branchId, 'payments.configure');
    vnpayEndpoint(input.environment);
    const urls = callbackUrls();
    const _id = new Types.ObjectId();
    const encryptedSecret = encryptVnpaySecret(merchantContext(scope, String(_id)), input.secret);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, route.tenantId, route.branchId, 'payments.configure', session);
      await VnpayMerchant.insertOne({ ...scope, _id, code: input.code, environment: input.environment, encryptedSecret }, { session });
      await Branch.updateOne({ _id: branch._id, tenantId: scope.tenantId }, { $set: { vnpayMerchantId: _id } }, { session });
      await logChange(scope, actorId, 'VNPAY_LINK', branch._id, session, { code: input.code, environment: input.environment });
      return { merchant: { code: input.code, environment: input.environment }, ...urls };
    });
  }

  @Delete()
  async unlink(@Req() req: Request, @Param() route: Route) {
    verifyOrigin(req);
    return transaction(async session => {
      const { scope, actorId, branch } = await access(req, route.tenantId, route.branchId, 'payments.configure', session);
      await Branch.updateOne({ _id: branch._id, tenantId: scope.tenantId }, { $unset: { vnpayMerchantId: 1 } }, { session });
      await logChange(scope, actorId, 'VNPAY_UNLINK', branch._id, session);
      return { ok: true };
    });
  }
}

@Controller('vnpay')
export class VnpayController {
  @Get('checkout/:reference')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Redirect('', 302)
  async checkout(@Req() req: Request, @Param('reference') reference: string) {
    if (!req.ip) throw new ConflictException('Không xác định được kết nối thanh toán.');
    return { url: await vnpayRedirect(reference, req.ip.replace(/^::ffff:/, '')) };
  }

  @Get('ipn')
  @Header('Cache-Control', 'no-store')
  async ipn(@Query() query: unknown) {
    const input = callback.safeParse(query);
    if (!input.success) return { RspCode: '97', Message: 'Invalid signature' };
    try {
      return await vnpayNotify(input.data);
    } catch {
      // A temporary failure must tell VNPAY to retry instead of acknowledging the payment.
      return { RspCode: '99', Message: 'Retry later' };
    }
  }

  @Get('return')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async finish(@Query() query: unknown) {
    const input = callback.safeParse(query);
    const status = input.success ? await vnpayReturnStatus(input.data) : 'INVALID';
    const message = status === 'PAID' ? 'Hóa đơn đã nhận thanh toán VNPAY.' : status === 'PENDING' ?
      'Đang chờ xác nhận từ VNPAY. Bạn có thể tải lại trang hoặc báo nhân viên kiểm tra hóa đơn.' : status === 'FAILED' ?
      'Giao dịch VNPAY chưa hoàn tất.' : 'Chưa xác nhận được giao dịch. Vui lòng báo nhân viên kiểm tra hóa đơn.';
    return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>JUEE POS · VNPAY</title><main><h1>Thanh toán VNPAY</h1><p>${message}</p></main></html>`;
  }
}
