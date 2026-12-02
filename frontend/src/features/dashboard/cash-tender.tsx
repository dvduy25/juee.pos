'use client';

import { MoneyInput } from '@/components/money-input';
import { useLanguage } from '@/i18n/language';
import { currency } from '@/lib/format';

export function CashTender({ due, value, onChange, requireFull = false }: {
  due: number; value: string; onChange: (value: string) => void; requireFull?: boolean;
}) {
  const { t } = useLanguage();
  const difference = Number(value) - due;
  return <div className="cash-tender">
    <label>{t("Tiền khách đưa (đ)")}<MoneyInput min={requireFull ? due : 0} value={value} onAmountChange={onChange} required={requireFull}/></label>
    <div className="list-row" aria-live="polite" data-short={difference < 0}>
      <span>{t(difference < 0 ? "Tiền còn thiếu" : "Tiền trả khách")}</span><strong>{currency.format(Math.abs(difference))}</strong>
    </div>
  </div>;
}
