'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/i18n/language';
import { CashTender } from './cash-tender';

export const paymentMethodLabels = { CASH: 'Tiền mặt', TRANSFER: 'Chuyển khoản' } as const;
export type PaymentMethod = keyof typeof paymentMethodLabels;

export function ServicePaymentField({ neutral = false, due }: { neutral?: boolean; due?: number }) {
  const { t } = useLanguage();
  const field = useRef<HTMLSelectElement>(null);
  const [method, setMethod] = useState('');
  const [tendered, setTendered] = useState<string>();
  useEffect(() => {
    const form = field.current?.form;
    const reset = () => { setMethod(''); setTendered(undefined); };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, []);
  return <><label>{neutral ? t("Phương thức thanh toán") : t("Phương thức thu")}<select ref={field} name="paymentMethod"
    value={method} onChange={event => { setMethod(event.target.value); setTendered(undefined); }} required>
    <option value="" disabled>{neutral ? t("Chọn phương thức") : t("Chọn phương thức đã nhận tiền")}</option>
    <option value="CASH">{t("Tiền mặt")}</option>
    <option value="TRANSFER">{neutral ? t("Chuyển khoản") : t("Chuyển khoản đã nhận")}</option>
  </select></label>
  {method === 'CASH' && due !== undefined && due > 0 && <CashTender due={due} value={tendered ?? String(due)} onChange={setTendered} requireFull/>}
  </>;
}
