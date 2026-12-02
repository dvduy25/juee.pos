'use client';

import { useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Printer, ScanLine } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { useLanguage } from '@/i18n/language';
import { currency, date, printReceipt } from '@/lib/format';

export type TransferIntent = {
  id: string; qrUrl: string; reference: string; amount: number; expiresAt: string;
} & ({ provider: 'VNPAY'; checkoutUrl: string } |
  { provider?: 'VIETQR'; bankAccount: { holder?: string; account: string } });

export function PaymentQr({ intent, billId }: { intent: TransferIntent; billId: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const title = intent.provider === 'VNPAY' ? t("QR mở cổng thanh toán VNPAY") : t("Mã VietQR chuyển khoản");
  const info = <>
    <strong>{currency.format(intent.amount)}</strong>
    {intent.provider !== 'VNPAY' && <p>{intent.bankAccount.holder} · {intent.bankAccount.account}</p>}
    <p>{t("Nội dung")} <strong>{intent.reference}</strong></p>
    <small>{t("Hết hạn")} {date(intent.expiresAt)}</small>
  </>;

  async function print() {
    setError(false);
    flushSync(() => setPrinting(true));
    try {
      await image.current?.decode();
      await printReceipt();
    } catch {
      setError(true);
    } finally {
      setPrinting(false);
    }
  }

  return <>
    <div className="actions">
      <button className="button" type="button" onClick={() => setOpen(true)}><ScanLine size={17}/> {t("Hiện QR trên màn hình")}</button>
      <button className="plain" type="button" disabled={printing} onClick={() => void print()}><Printer size={17}/> {t("In phiếu QR riêng")}</button>
    </div>
    {error && <p className="error" role="alert">{t("Không mở được trình in. Hãy bấm nút in để thử lại.")}</p>}
    {open && <BusinessDialog title={title} close={() => setOpen(false)}>
      <div className="payment-qr-display">
        <img src={intent.qrUrl} width={280} height={280} alt={title} referrerPolicy="no-referrer"/>
        {info}
        {intent.provider === 'VNPAY' && <a className="plain" href={intent.checkoutUrl} target="_blank" rel="noreferrer">{t("Mở cổng thanh toán VNPAY")}</a>}
      </div>
    </BusinessDialog>}
    {printing && createPortal(<section className="print-receipt bill-print payment-qr-slip">
      <h2>{title}</h2><p>{t("HÓA ĐƠN #")}{billId.slice(-8).toUpperCase()}</p>
      <img src={intent.qrUrl} ref={image} width={192} height={192} alt={title} referrerPolicy="no-referrer"/>
      {info}
    </section>, document.body)}
  </>;
}
