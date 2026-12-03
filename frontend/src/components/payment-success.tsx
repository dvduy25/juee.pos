'use client';

import { CircleCheck } from 'lucide-react';
import { useLanguage } from '@/i18n/language';

export function PaymentSuccess() {
  const { t } = useLanguage();
  return <p className="payment-success no-print" role="status"><CircleCheck size={20} aria-hidden="true"/>
    {t('Thanh toán thành công')}
  </p>;
}
