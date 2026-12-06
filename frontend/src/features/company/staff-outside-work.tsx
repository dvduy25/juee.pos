'use client';

import { useState } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { useAction } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { date, submit, value } from '@/lib/format';

export type OutsideWorkRecord = { id: string; staffName: string; checkedInAt: string; checkedOutAt?: string;
  autoClosedAt?: string; outsideWorkApprovedAt?: string; outsideOvertimeMinutes?: number; payrollPaymentId?: string };

const reviewTitles = {
  confirm: 'Xác nhận làm ngoài ca',
  revoke: 'Thu hồi xác nhận làm ngoài ca',
  overtime: 'Duyệt giờ làm thêm',
  'revoke-overtime': 'Thu hồi duyệt giờ làm thêm',
} as const;
type Review = keyof typeof reviewTitles;

export function attendedMinutes(item: OutsideWorkRecord) {
  return item.checkedOutAt ? Math.max(0, Math.floor((Date.parse(item.checkedOutAt) - Date.parse(item.checkedInAt)) / 60_000)) : undefined;
}

export function OutsideWorkReview({ item }: { item: OutsideWorkRecord }) {
  const { t } = useLanguage();
  const action = useAction();
  const [review, setReview] = useState<Review>();
  const confirmed = !!item.outsideWorkApprovedAt;
  const overtime = item.outsideOvertimeMinutes;
  const minutes = attendedMinutes(item);

  function open(next: Review) {
    action.clearFeedback();
    setReview(next);
  }

  if (item.payrollPaymentId) return <span className="badge">{t('Đã trả lương')}</span>;

  return <>
    {confirmed ? <span className="badge">{t('Đã xác nhận làm ngoài ca')}</span> :
      <span className="badge warning">{t('Chờ xác nhận làm ngoài ca')}</span>}
    {overtime != null && <span className="badge">{t('Đã duyệt {0} phút làm thêm', overtime)}</span>}
    {confirmed && !!minutes && overtime == null && <span className="badge warning">{t('Chờ duyệt giờ làm thêm')}</span>}
    <button type="button" className="plain" aria-haspopup="dialog" onClick={() => open(confirmed ? 'revoke' : 'confirm')}>
      {t(confirmed ? reviewTitles.revoke : reviewTitles.confirm)}
    </button>
    {confirmed && !!minutes && <button type="button" className="plain" aria-haspopup="dialog" onClick={() => open('overtime')}>
      {t(overtime != null ? 'Sửa số phút làm thêm' : reviewTitles.overtime)}
    </button>}
    {overtime != null && <button type="button" className="plain" aria-haspopup="dialog" onClick={() => open('revoke-overtime')}>
      {t(reviewTitles['revoke-overtime'])}
    </button>}
    {review && <BusinessDialog title={t(reviewTitles[review])} close={() => setReview(undefined)} pending={action.pending}>
      <p><strong>{item.staffName}</strong></p>
      <p className="muted">{t('Vào')} {date(item.checkedInAt)}{item.checkedOutAt && ` · ${t('Ra')} ${date(item.checkedOutAt)}`}</p>
      {review === 'confirm' && <p className="muted">{t('Duyệt số phút làm thêm sau khi nhân viên check-out để tính lương.')}</p>}
      {review === 'revoke' && <p className="muted">{t('Lượt này sẽ trở về trạng thái chờ xác nhận cùng số giờ làm thêm.')}</p>}
      <form onSubmit={event => submit(event, form => {
        const body = review === 'overtime' || review === 'revoke-overtime' ?
          { action: 'OVERTIME', minutes: review === 'overtime' ? Number(value(form, 'minutes')) : null } :
          { action: 'WORK', approved: review === 'confirm' };
        void action.send(`/staff-attendance/${item.id}/outside-review`, body, { method: 'PATCH' })
          .then(result => { if (result) setReview(undefined); });
      })}>
        {review === 'overtime' && <label>{t('Số phút làm thêm được duyệt')}
          <input name="minutes" type="number" inputMode="numeric" min={1} max={minutes} step={1} required
            defaultValue={overtime ?? (item.autoClosedAt ? undefined : minutes)}/>
          <small>{item.autoClosedAt ? t('Lượt này tự động check-out. Nhập số phút làm thêm đã kiểm tra.') :
            t('Thời gian chấm công là {0} phút. Chỉ số phút được duyệt sẽ tính lương.', minutes ?? 0)}</small>
        </label>}
        {action.feedback}
        <button type="submit" className="button" disabled={action.pending}>{t('Xác nhận')}</button>
      </form>
    </BusinessDialog>}
  </>;
}
