'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import Link from 'next/link';
import { CloudUpload, RefreshCw } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, State } from '@/components/business-ui';
import { useAction, useBusiness } from '@/hooks/use-business';
import { currency, date } from '@/lib/format';
import { usesTables } from '@/types/business';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';
import { cloudBackupHref } from './navigation';

type Status = { enabled: boolean; waiting: number; branches: number; running: boolean; syncedAt?: string;
  error?: 'connection' | 'permission' | 'conflict'; detail?: string };

export const retailSyncStatusKey = ['desktop-retail-sync'];

export function RetailSync({ formId, busy, onDisable }: { formId: string; busy: boolean; onDisable: () => void }) {
  const { t, language } = useLanguage();
  const status = useQuery({ queryKey: retailSyncStatusKey, queryFn: () => api<Status>('/desktop-backups/sync'),
    networkMode: 'always', refetchInterval: 5000 });
  const data = status.data;

  const time = data?.syncedAt && new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'vi-VN', {
    dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(data.syncedAt));

  return <section className="card" aria-labelledby="desktop-retail-sync-title">
    <h2 id="desktop-retail-sync-title"><RefreshCw size={20} aria-hidden="true"/> {t('Đồng bộ bán hàng với web')}</h2>
    <p className="muted">{t('Đồng bộ hóa đơn đã thu đủ tiền mặt tại quầy, tại bàn và mang về, cùng phần trừ kho của chi nhánh đã liên kết.')}</p>
    {data && <div className="list-row">
      <div>
        <strong>{t(data.enabled ? 'Đang bật' : 'Đang tắt')}</strong>
        <small>{t('{0} giao dịch trên máy đang chờ gửi', data.waiting)}</small>
      </div>
      {data.enabled && <button type="button" className="plain" disabled={busy || data.running} onClick={onDisable}>
        {t('Tắt đồng bộ')}
      </button>}
    </div>}
    {data?.enabled && <p className="muted">{t('{0} chi nhánh liên kết với web', data.branches)}</p>}
    {time && <p className="muted">{t('Đồng bộ lần cuối lúc {0}', time)}</p>}
    {data?.error === 'connection' && <p className="notice" role="status">{t('Đang chờ kết nối. Ứng dụng sẽ tự đồng bộ lại.')}</p>}
    {data?.error === 'permission' && <p className="notice" role="status">{t('Quyền đồng bộ đã thay đổi. Hãy kết nối lại.')}</p>}
    {data?.error === 'conflict' && <p className="notice" role="status">{t(data.detail || 'Có giao dịch cần kiểm tra trước khi đồng bộ.')}</p>}
    {data && <button className={data.enabled ? 'plain' : 'button'} type="submit" form={formId} value="sync-enable" disabled={busy || data.running}>
      {t(data.error === 'permission' ? 'Kết nối lại đồng bộ' : data.enabled ? 'Cập nhật chi nhánh đồng bộ' : 'Bật đồng bộ với web')}
    </button>}
    {status.error && <p className="error" role="alert">{t(status.error.message)}</p>}
  </section>;
}

type Queue = Omit<Status, 'branches' | 'detail'> & { held?: number; entries: { billId: string; sent: boolean; totalAmount: number; paidAt: string; detail?: string }[];
  incomingIssue?: { billId: string; detail: string } };

export function CounterSync() {
  const { t } = useLanguage();
  const { branch, tenantId, mode, root, role } = useBusiness();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const channel = usesTables(mode) ? 'restaurant' : 'retail';
  const path = `/desktop-backups/sync/${tenantId}/${branch.id}`;
  const query = useQuery({ queryKey: ['business', root, 'sale-queue', channel, page],
    queryFn: () => api<Queue>(`${path}?channel=${channel}&page=${page}`), refetchInterval: 6000, networkMode: 'always' });
  const status = query.data;
  const label = status?.held ? t('{0} đơn cần kiểm tra', status.held) : status?.waiting ? t('{0} đơn chờ gửi', status.waiting) : status?.running ? t('Đang đồng bộ…') :
    status?.error === 'connection' ? t('Chờ kết nối') : status?.error === 'permission' || status?.incomingIssue ? t('Cần kiểm tra đồng bộ') :
    status?.enabled && status.syncedAt ? t('Đã đồng bộ với web') : t('Đồng bộ đơn hàng');
  return <div className="counter-sync no-print">
    <button className="plain" type="button" aria-haspopup="dialog" onClick={() => { action.clearFeedback(); setPage(1); setOpen(true); }}>
      <CloudUpload size={17} aria-hidden="true"/>{label}
    </button>
    {open && <BusinessDialog title={t('Đồng bộ đơn hàng')} close={() => { setOpen(false); setPage(1); }}>
      <State query={query}/>
      {status && <><p className="muted">{t('Đơn chờ gửi được giữ trên máy. Ứng dụng tự gửi lại khi đang mở và có mạng.')}</p>
        {!!status.held && <p className="notice" role="status">{t('Kiểm tra các đơn báo lỗi rồi bấm thử lại. Những đơn độc lập vẫn được đồng bộ.')}</p>}
        {status.syncedAt && <p>{t('Đồng bộ lần cuối lúc {0}', date(status.syncedAt))}</p>}
        {status.error === 'connection' && <p className="notice" role="status">{t('Đang chờ kết nối. Ứng dụng sẽ tự đồng bộ lại.')}</p>}
        {(!status.enabled || status.error === 'permission') && <p className="notice" role="status">
          {t(status.enabled ? 'Quyền đồng bộ đã thay đổi. Hãy kết nối lại.' : 'Chi nhánh chưa bật đồng bộ cho loại đơn này.')}{' '}
          {role === 'OWNER' && <Link className="plain" href={cloudBackupHref}>{t('Sao lưu đám mây')}</Link>}
        </p>}
        {status.incomingIssue && <p className="error" role="status">{t('Đơn từ web #{0}', status.incomingIssue.billId.slice(-8).toUpperCase())}
          {' · '}{t(status.incomingIssue.detail)}</p>}
        {status.entries.map(entry => <div className="list-row counter-detail-row" key={entry.billId}>
          <div><Link href={`/dashboard/payments?bill=${entry.billId}`} onClick={() => setOpen(false)}>#{entry.billId.slice(-8).toUpperCase()}</Link>
            <small>{date(entry.paidAt)} · {currency.format(entry.totalAmount)}</small>{entry.detail && <small className="error">{t(entry.detail)}</small>}</div>
          <span className={`badge${entry.sent ? '' : ' warning'}`}>{t(entry.sent ? 'Đã lên web' : entry.detail ? 'Cần kiểm tra' : 'Đã lưu trên máy')}</span>
        </div>)}
        {!status.entries.length && page === 1 && <p className="muted">{t('Chưa có đơn trong hàng đợi.')}</p>}
        {(page > 1 || status.waiting > 8) && <Pager page={page} full={page * 8 < status.waiting} onChange={setPage}/>}
        {status.enabled && role !== 'ACCOUNTANT' && <button type="button" className="button"
          disabled={action.pending || status.running || status.error === 'permission'}
          onClick={() => void action.send(`${path}/retry?channel=${channel}`, {}, { absolute: true, message: 'Đang thử đồng bộ lại.' })}>
          {t('Thử đồng bộ lại')}
        </button>}
      </>}
      {action.feedback}
    </BusinessDialog>}
  </div>;
}
