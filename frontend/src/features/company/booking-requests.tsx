'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CalendarDays, Copy, Link2, Phone } from 'lucide-react';
import { Pager, State } from '@/components/business-ui';
import { BusinessDialog } from '@/components/business-dialog';
import { useBusiness } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';
import { BookingCoverSettings } from './booking-cover-settings';
import type { DiningTable } from '@/types/business';

const statuses = { PENDING: 'Chờ xác nhận', CONFIRMED: 'Đã xác nhận', DECLINED: 'Đã từ chối' } as const;
type Status = keyof typeof statuses;
type Booking = { id: string; guestName: string; phone: string; startsAt: string; endsAt?: string; partySize: number;
  note?: string; tableId?: string; option?: { name: string } };
type BookingQueue = { enabled: boolean; bookingPath?: string; coverVersion?: string; items: Booking[]; hasMore: boolean };

function BookingLinkSettings({ bookingPath, enabled, toggle, pending }: {
  bookingPath: string; enabled?: boolean; toggle?: () => void; pending: boolean;
}) {
  const { t } = useLanguage();
  const [origin, setOrigin] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const linkField = useRef<HTMLInputElement>(null);
  useEffect(() => setOrigin(window.location.origin), []);
  const link = origin + bookingPath;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopyMessage("Đã sao chép link đặt trước.");
    } catch {
      linkField.current?.focus();
      linkField.current?.select();
      setCopyMessage("Hãy sao chép link đã được chọn.");
    }
  }

  return <section className="card booking-link">
    <div>
      <h2><Link2 size={19} aria-hidden="true"/>{t("Link đặt trước của chi nhánh")}</h2>
      <p className="muted">{t(enabled === false ? "Bật nhận đặt trước để khách dùng link này." : "Gửi link này cho khách để nhận yêu cầu đặt trước.")}</p>
    </div>
    {enabled !== undefined && <>
      <div className="actions">
        <span className="badge">{t(enabled ? "Đang nhận đặt trước" : "Đã tắt đặt trước")}</span>
        {toggle && <button type="button" className="plain" disabled={pending} onClick={() => {
          setCopyMessage('');
          toggle();
        }}>{t(enabled ? "Tắt nhận đặt trước" : "Bật nhận đặt trước")}</button>}
      </div>
      {origin && <div className="booking-link-controls">
        <input aria-label={t("Link đặt trước của chi nhánh")} value={link} readOnly ref={linkField}/>
        {enabled && <>
          <button className="button" type="button" onClick={() => void copyLink()}><Copy size={16} aria-hidden="true"/>{t("Sao chép link")}</button>
          <a className="plain" href={link} target="_blank" rel="noreferrer">{t("Mở trang của khách")} <ArrowUpRight size={16} aria-hidden="true"/></a>
          {copyMessage && <small role="status">{t(copyMessage)}</small>}
        </>}
      </div>}
    </>}
  </section>;
}

export function BookingRequests({ desk = false, deskTables, onReview }: { desk?: boolean; deskTables?: DiningTable[]; onReview?: () => void } = {}) {
  const { branch, role, root, tenantId } = useBusiness();
  const { language, t } = useLanguage();
  const client = useQueryClient();
  const [status, setStatus] = useState<Status>('PENDING');
  const [page, setPage] = useState(1);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [tableChoices, setTableChoices] = useState<Record<string, string>>({});
  const path = root + '/booking-requests';
  const queryKey = ['booking-requests', tenantId, branch.id];
  const deskParam = desk ? '?desk=1' : '';
  const queue = useQuery({ queryKey: [...queryKey, desk, status, page],
    queryFn: () => api<BookingQueue>(`${path}?status=${status}&page=${page}${desk ? '&desk=1' : ''}`), refetchInterval: status === 'PENDING' ? 6000 : false });
  const bookingPath = queue.data?.bookingPath ?? `/dat-truoc/${tenantId}/${branch.id}`;
  const update = useMutation({
    mutationFn: ({ target, body }: { target: string; body: { enabled: boolean; reason?: 'FULL' } | { status: Exclude<Status, 'PENDING'>; tableId?: string } }) =>
      api(path + '/' + target + deskParam, 'PATCH', body),
    onSuccess: () => onReview?.(),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: ['business', root, '/booking-requests/pending'] }),
        client.invalidateQueries({ queryKey: ['business', root, '/customer-activity'] }),
      ]);
    },
  });
  const settingsError = update.error && update.variables?.target === 'settings';
  const setEnabled = (enabled: boolean, reason?: 'FULL') => update.mutate({ target: 'settings', body: { enabled, reason } });
  const time = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'vi-VN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh',
  });

  return <div className="booking-admin">
    {desk && queue.isSuccess && <section className="card booking-link" aria-label={t("Link đặt trước của chi nhánh")}>
      <div className="booking-link-controls">
        {role === 'OWNER' && <label className="option-switch">
          <span>{t(branch.mode === 'TICKETS' ? "Tạm dừng bán vé" : "Tạm dừng đặt trước")}</span>
          <input type="checkbox" role="switch" checked={!queue.data.enabled} disabled={update.isPending}
            onChange={event => {
              if (event.currentTarget.checked && deskTables) setPauseOpen(true);
              else setEnabled(!event.currentTarget.checked);
            }}/>
          <span className="option-switch-track" aria-hidden="true"/>
        </label>}
        <a className="plain" href={bookingPath} target="_blank" rel="noreferrer">
          {t("Mở trang đặt trước")} <ArrowUpRight size={16} aria-hidden="true"/>
        </a>
      </div>
      {settingsError && update.error && <p className="error" role="alert">{t(update.error.message)}</p>}
    </section>}
    {pauseOpen && <BusinessDialog title={t("Tạm dừng đặt trước")} close={() => setPauseOpen(false)}>
      <p className="muted">{t("Chọn thông báo hiển thị trên trang đặt trước của khách.")}</p>
      <div className="actions">
        <button className="plain" type="button" onClick={() => { setPauseOpen(false); setEnabled(false); }}>{t("Đã dừng nhận khách")}</button>
        <button className="button" type="button" onClick={() => { setPauseOpen(false); setEnabled(false, 'FULL'); }}>{t("Đã hết bàn")}</button>
      </div>
    </BusinessDialog>}
    {!desk && <BookingLinkSettings bookingPath={bookingPath} enabled={queue.data?.enabled} pending={update.isPending}
      toggle={role === 'OWNER' && queue.data ? () => setEnabled(!queue.data.enabled) : undefined}/>}
    {!desk && role === 'OWNER' && queue.isSuccess && <BookingCoverSettings path={path} version={queue.data.coverVersion}
      onChange={() => client.invalidateQueries({ queryKey })}/>}
    <section className="card booking-queue">
      <h2><CalendarDays size={19} aria-hidden="true"/>{t("Yêu cầu đặt trước")}</h2>
      <div className="status-filters" role="group" aria-label={t("Trạng thái đặt trước")}>
        {(Object.keys(statuses) as Status[]).map(value => <button key={value} className="plain" type="button"
          disabled={update.isPending} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(1); update.reset(); }}>
          {t(statuses[value])}
        </button>)}
      </div>
      {update.error && (!desk || !settingsError) && <p className="error" role="alert">{t(update.error.message)}</p>}
      <State query={queue}/>
      {queue.isSuccess && !queue.data.items.length && <p className="muted">{t("Chưa có yêu cầu đặt trước ở trạng thái này.")}</p>}
      {queue.data?.items.map(item => <article className="booking-queue-entry" key={item.id}>
        <div>
          <strong>{item.guestName}</strong>
          <small>{time.format(new Date(item.startsAt))}{item.endsAt && ` – ${time.format(new Date(item.endsAt))}`}</small>
          <small>{t(branch.mode === 'TICKETS' ? "{0} vé" : "{0} khách", item.partySize)}</small>
          {item.option && <small>{t("Đã chọn {0}", item.option.name)}</small>}
          {item.tableId && <small>{deskTables?.find(table => table.id === item.tableId)?.name}</small>}
          {item.note && <p>{item.note}</p>}
        </div>
        <div className="actions">
          <a className="plain" href={`tel:${item.phone}`}><Phone size={16} aria-hidden="true"/>{item.phone}</a>
          {status === 'PENDING' && <>
            {deskTables && <select aria-label={t("Chọn bàn cho {0}", item.guestName)} value={tableChoices[item.id] ?? ''}
              onChange={event => setTableChoices(current => ({ ...current, [item.id]: event.target.value }))}>
              <option value="">{t("Chưa xếp bàn")}</option>
              {deskTables.filter(table => !table.sessionId && !table.reserved).map(table => <option key={table.id} value={table.id}>{table.name}</option>)}
            </select>}
            <button type="button" className="plain" disabled={update.isPending} onClick={() =>
              update.mutate({ target: item.id, body: { status: 'DECLINED' } })}>{t("Từ chối")}</button>
            <button type="button" className="button" disabled={update.isPending} onClick={() =>
              update.mutate({ target: item.id, body: { status: 'CONFIRMED', tableId: tableChoices[item.id] || undefined } })}>{t("Xác nhận")}</button>
          </>}
        </div>
      </article>)}
      {queue.data && (page > 1 || queue.data.hasMore) && <Pager page={page} full={queue.data.hasMore} onChange={setPage}/>}
    </section>
  </div>;
}
