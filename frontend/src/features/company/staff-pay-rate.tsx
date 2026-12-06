'use client';

import { useState } from 'react';
import { MoneyInput } from '@/components/money-input';
import { useLanguage } from '@/i18n/language';
import { amount, value } from '@/lib/format';

export type StaffPayRate = { effectiveOn: string; unit: 'HOUR' | 'SHIFT'; rate: number; overtimeRate: number; shiftMinutes?: number };

export function readStaffPayRate(form: FormData): StaffPayRate {
  const unit = value(form, 'payUnit') as StaffPayRate['unit'];
  return { effectiveOn: value(form, 'effectiveOn'), unit, rate: amount(form, 'rate'), overtimeRate: amount(form, 'overtimeRate'),
    ...(unit === 'SHIFT' && { shiftMinutes: amount(form, 'shiftHours') * 60 + amount(form, 'shiftExtraMinutes') }) };
}

export function StaffPayRateFields({ rate, effectiveOn }: { rate?: StaffPayRate; effectiveOn: string }) {
  const { t } = useLanguage();
  const [unit, setUnit] = useState<StaffPayRate['unit']>(rate?.unit ?? 'HOUR');
  return <>
    <div className="columns">
      <label>{t('Cách trả lương')}<select name="payUnit" value={unit} onChange={event => setUnit(event.target.value as StaffPayRate['unit'])}>
        <option value="HOUR">{t('Theo giờ')}</option><option value="SHIFT">{t('Theo ca')}</option>
      </select></label>
      <label>{t('Áp dụng từ ngày')}<input type="date" name="effectiveOn" min="1970-01-01" defaultValue={effectiveOn} required/></label>
    </div>
    <div className="columns">
      <label>{t(unit === 'HOUR' ? 'Đơn giá (đ/giờ)' : 'Đơn giá (đ/ca)')}
        <MoneyInput name="rate" min={1} max={1000000000000} defaultValue={rate?.rate} required/></label>
      <label>{t('Tăng ca (đ/giờ)')}<MoneyInput name="overtimeRate" min={1} max={1000000000000} defaultValue={rate?.overtimeRate} required/></label>
    </div>
    {unit === 'SHIFT' && <fieldset>
      <legend>{t('Thời lượng một ca')}</legend>
      <div className="columns">
        <label>{t('Số giờ')}<input name="shiftHours" type="number" min={0} max={24} step={1}
          defaultValue={Math.floor((rate?.shiftMinutes ?? 480) / 60)} required/></label>
        <label>{t('Số phút lẻ')}<input name="shiftExtraMinutes" type="number" min={0} max={59} step={1}
          defaultValue={(rate?.shiftMinutes ?? 480) % 60} required/></label>
      </div>
      <small>{t('Tính đủ đơn giá khi làm đủ thời lượng một ca. Làm ít hơn tính theo tỷ lệ thời gian thực tế. Duyệt ca để tính tiền phần giờ vượt.')}</small>
    </fieldset>}
    {unit === 'HOUR' && <small>{t('Giờ làm thêm được tính theo lịch đã xếp và xác nhận tăng ca của quản lý.')}</small>}
  </>;
}
