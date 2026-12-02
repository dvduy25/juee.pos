import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { transaction } from '../config/db';
import type { Scope } from '../middleware/business-access';
import { Bill, Branch, IncomingTransfer, Payment, PaymentIntent, VnpayMerchant } from '../models';
import { isDuplicate } from '../utils/db';
import { collect, lockPaymentBill, pendingVnpay } from './sales';
import { apiOrigin, decryptVnpaySecret, vnpayEndpoint, vnpayQuery, vnpayReference, validVnpaySignature, vnpaySignature, vnpayTime } from './vnpay-protocol';

const root = '/api/v1/vnpay';
export const merchantContext = (scope: Scope, merchantId: string) => `${scope.tenantId}:${scope.branchId}:${merchantId}`;

export function callbackUrls() {
  const base = apiOrigin() + root;
  return { ipnUrl: base + '/ipn', returnUrl: base + '/return' };
}

export async function createVnpayIntent(scope: Scope, billId: string, amount: number, session: ClientSession) {
  const bill = await lockPaymentBill(scope, billId, session);
  if (bill.status !== 'OPEN' || amount > bill.totalAmount - bill.paidAmount) throw new ConflictException('Số tiền không còn khả dụng.');
  if (amount < 5000 || amount > 9_999_999_999) throw new ConflictException('VNPAY nhận thanh toán từ 5.000 đ đến 9.999.999.999 đ.');
  const current = await pendingVnpay(scope, bill._id, session);
  if (current) {
    if (current.amount !== amount) throw new ConflictException('Hóa đơn đang chờ thanh toán VNPAY với số tiền khác.');
    return { id: String(current._id), amount: current.amount, reference: current.reference, expiresAt: current.expiresAt };
  }
  const branch = await Branch.findOne({ tenantId: scope.tenantId, _id: scope.branchId }).select('vnpayMerchantId').session(session).lean();
  const merchant = branch?.vnpayMerchantId && await VnpayMerchant.findOne({ ...scope, _id: branch.vnpayMerchantId }).session(session).lean();
  if (!merchant) throw new ConflictException('Chi nhánh chưa liên kết VNPAY.');
  vnpayEndpoint(merchant.environment);
  callbackUrls();

  // Retire older VietQR intents so only one payment route can claim the bill.
  await PaymentIntent.updateMany({ ...scope, billId: bill._id, status: 'PENDING', vnpayMerchantId: null },
    { $min: { expiresAt: new Date() } }, { session });
  const intent = await PaymentIntent.insertOne({ ...scope, billId: bill._id, amount, vnpayMerchantId: merchant._id,
    reference: 'JV' + randomBytes(18).toString('hex').toUpperCase(), expiresAt: new Date(Date.now() + 15 * 60_000) }, { session });
  return { id: intent.id, amount: intent.amount, reference: intent.reference, expiresAt: intent.expiresAt };
}

export const vnpayCheckoutUrl = (reference: string) => `${apiOrigin()}${root}/checkout/${reference}`;

async function intentAndMerchant(reference: string, session?: ClientSession) {
  if (!vnpayReference.test(reference)) return;
  const intent = await PaymentIntent.findOne({ reference, vnpayMerchantId: { $type: 'objectId' } }).session(session ?? null).lean();
  if (!intent) return;
  const scope = { tenantId: intent.tenantId, branchId: intent.branchId };
  const merchant = await VnpayMerchant.findOne({ ...scope, _id: intent.vnpayMerchantId }).select('+encryptedSecret').session(session ?? null).lean();
  if (!merchant || (merchant.environment === 'SANDBOX' && process.env.NODE_ENV === 'production')) return;
  const secret = decryptVnpaySecret(merchantContext(scope, String(merchant._id)), merchant.encryptedSecret);
  return { intent, merchant, scope, secret };
}

export async function vnpayRedirect(reference: string, ip: string) {
  const context = await intentAndMerchant(reference);
  if (!context) throw new NotFoundException('Mã thanh toán không tồn tại.');
  const { intent, scope, merchant, secret } = context;
  const bill = await Bill.findOne({ ...scope, _id: intent.billId, status: 'OPEN' }).select('totalAmount paidAmount').lean();
  if (!bill || intent.status !== 'PENDING' || intent.expiresAt <= new Date() || intent.amount > bill.totalAmount - bill.paidAmount) {
    throw new ConflictException('Mã thanh toán hết hạn hoặc hóa đơn đã đổi. Vui lòng liên hệ nhân viên.');
  }
  const fields = { vnp_Version: '2.1.0', vnp_Command: 'pay', vnp_TmnCode: merchant.code, vnp_Amount: String(intent.amount * 100),
    vnp_CurrCode: 'VND', vnp_TxnRef: reference, vnp_OrderInfo: 'Thanh toan hoa don JUEE POS ' + reference, vnp_OrderType: 'other',
    vnp_Locale: 'vn', vnp_BankCode: 'VNPAYQR', vnp_ReturnUrl: callbackUrls().returnUrl, vnp_IpAddr: ip,
    vnp_CreateDate: vnpayTime(intent.createdAt), vnp_ExpireDate: vnpayTime(intent.expiresAt) };
  return `${vnpayEndpoint(merchant.environment)}?${vnpayQuery(fields)}&vnp_SecureHash=${vnpaySignature(fields, secret)}`;
}

function validPayment(fields: Record<string, string>, context: NonNullable<Awaited<ReturnType<typeof intentAndMerchant>>>) {
  return fields.vnp_TmnCode === context.merchant.code && validVnpaySignature(fields, context.secret);
}

export async function vnpayReturnStatus(fields: Record<string, string>) {
  const context = await intentAndMerchant(fields.vnp_TxnRef ?? '');
  if (!context || !validPayment(fields, context) || fields.vnp_Amount !== String(context.intent.amount * 100)) return 'INVALID';
  if (fields.vnp_ResponseCode !== '00' || fields.vnp_TransactionStatus !== '00') return 'FAILED';
  return context.intent.status;
}

export async function vnpayNotify(fields: Record<string, string>) {
  try {
    return await transaction(async session => {
      const context = await intentAndMerchant(fields.vnp_TxnRef ?? '', session);
      if (!context) return { RspCode: '01', Message: 'Order not found' };
      if (!validPayment(fields, context)) return { RspCode: '97', Message: 'Invalid signature' };
      const { scope, intent, merchant } = context;
      if (fields.vnp_Amount !== String(intent.amount * 100)) return { RspCode: '04', Message: 'Invalid amount' };
      if (intent.status === 'PAID' || intent.status === 'REVIEW') return { RspCode: '02', Message: 'Order already confirmed' };
      if (fields.vnp_ResponseCode !== '00' || fields.vnp_TransactionStatus !== '00') {
        if (intent.status === 'FAILED') return { RspCode: '02', Message: 'Order already confirmed' };
        await PaymentIntent.updateOne({ ...scope, _id: intent._id }, { $set: { status: 'FAILED' } }, { session });
        return { RspCode: '00', Message: 'Confirm success' };
      }
      if (!/^\d{1,15}$/.test(fields.vnp_TransactionNo ?? '')) return { RspCode: '99', Message: 'Invalid transaction number' };
      const provider = 'VNPAY';
      const transactionId = `${merchant.environment}:${merchant.code}:${fields.vnp_TransactionNo}`;
      if (await IncomingTransfer.exists({ provider, transactionId }).session(session) ||
          await Payment.exists({ provider, providerTransactionId: transactionId }).session(session)) {
        return { RspCode: '02', Message: 'Order already confirmed' };
      }
      const bill = await lockPaymentBill(scope, String(intent.billId), session);
      const canCollect = bill.status === 'OPEN' && intent.amount <= bill.totalAmount - bill.paidAmount;
      if (canCollect) await collect(scope, String(intent.billId), undefined, { method: 'TRANSFER', amount: intent.amount,
        reference: intent.reference, provider, providerTransactionId: transactionId }, session);
      await IncomingTransfer.insertOne({ ...scope, intentId: intent._id, provider, transactionId, account: merchant.code,
        reference: intent.reference, amount: intent.amount, status: canCollect ? 'MATCHED' : 'REVIEW',
        reviewReason: canCollect ? undefined : 'BILL_CHANGED' }, { session });
      await PaymentIntent.updateOne({ ...scope, _id: intent._id }, { $set: { status: canCollect ? 'PAID' : 'REVIEW' } }, { session });
      return { RspCode: '00', Message: 'Confirm success' };
    });
  } catch (error) {
    if (isDuplicate(error)) {
      const confirmed = await PaymentIntent.exists({ reference: fields.vnp_TxnRef, status: { $in: ['PAID', 'REVIEW'] } });
      if (confirmed) return { RspCode: '02', Message: 'Order already confirmed' };
    }
    throw error;
  }
}
