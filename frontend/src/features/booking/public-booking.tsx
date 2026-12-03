'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CalendarDays, Check, CirclePause, Layers3, MapPin } from 'lucide-react';
import { LanguageSwitch } from '@/components/language-switch';
import { useLanguage } from '@/i18n/language';
import { ApiError, api, requestKey } from '@/services/api-client';
import type { Branch } from '@/types/business';
import { usesTables } from '@/types/business';
import { TableBooking } from './table-booking';

type BookingOption = { id: string; name: string; durationHours?: number };
type BookingInfo = { storeName: string; branchName: string; mode: Branch['mode']; coverUrl?: string; options?: BookingOption[] };

export function PublicBooking({ tenantId, branchId }: { tenantId: string; branchId: string }) {
  const { t } = useLanguage();
  const path = `/bookings/${tenantId}/${branchId}`;
  const [info, setInfo] = useState<BookingInfo>();
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);
  const paused = error instanceof ApiError && error.code === 'BOOKING_PAUSED';

  useEffect(() => {
    let active = true;
    api<BookingInfo>(path).then(result => { if (active) setInfo(result); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause : new Error('Không thể tải trang đặt trước.')); });
    return () => { active = false; };
  }, [path, attempt]);

  return <main className={info && usesTables(info.mode) ? 'booking-page booking-page--table' : 'booking-page'} data-theme={info?.mode}>
    <header className="booking-public-header">
      <span className="brand"><Layers3 size={23} aria-hidden="true"/> JUEE POS</span>
      <LanguageSwitch/>
    </header>
    {paused ? <section className="card booking-unavailable booking-paused" role="status">
      <span className="booking-public-icon"><CirclePause size={24} aria-hidden="true"/></span>
      <h1>{t(error.message)}</h1>
      <button className="plain" type="button" onClick={() => { setError(undefined); setAttempt(value => value + 1); }}>{t("Thử lại")}</button>
    </section> : info ? <BookingForm info={info} path={path} onPaused={cause => { setInfo(undefined); setError(cause); }}/> : <section className="card booking-unavailable">
      <h1>{t("Đặt trước")}</h1>
      {error ? <>
        <p role="alert">{t(error.message)}</p>
        {(!(error instanceof ApiError) || error.status !== 404) &&
          <button className="button" type="button" onClick={() => { setError(undefined); setAttempt(value => value + 1); }}>{t("Thử lại")}</button>}
      </> : <div className="skeleton" aria-label={t("Đang tải")}/>}
    </section>}
  </main>;
}

function BookingForm({ info, path, onPaused }: { info: BookingInfo; path: string; onPaused: (error: ApiError) => void }) {
  const { t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<{ startsAt: string; partySize: number; optionName?: string }>();
  const [error, setError] = useState('');
  const [optionId, setOptionId] = useState('');
  const [failedCover, setFailedCover] = useState<string>();
  const coverUrl = info.coverUrl === failedCover ? undefined : info.coverUrl;
  const submitting = useRef(false);
  const lastAttempt = useRef<{ payload: string; key: string }>(undefined);
  const hotel = info.mode === 'HOTEL';
  const tickets = info.mode === 'TICKETS';
  const title = hotel ? 'Đặt phòng' : tickets ? 'Đặt vé' : 'Đặt trước';
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const selectedOption = info.options?.find(option => option.id === optionId);
  const ticketOptionsUnavailable = tickets && info.options?.length === 0;
  const packageHours = hotel ? selectedOption?.durationHours : undefined;
  const optionField = !!info.options?.length && <label>
    {t(tickets ? "Loại vé" : hotel ? "Gói lưu trú" : usesTables(info.mode) ? "Gói buffet" : "Gói hội viên")}
    <select name="optionId" required={tickets} value={optionId} disabled={pending} onChange={event => setOptionId(event.currentTarget.value)}>
      <option value="" disabled={tickets}>{t(tickets ? "Chọn loại vé" : hotel ? "Đặt phòng theo ngày" : "Chọn gói (không bắt buộc)")}</option>
      {info.options.map(option => <option key={option.id} value={option.id}>
        {option.durationHours ? t("{0} · {1} giờ", option.name, option.durationHours) : option.name}
      </option>)}
    </select>
  </label>;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const data = new FormData(event.currentTarget);
    const input = {
      guestName: data.get('guestName'),
      phone: data.get('phone'),
      startsAt: `${data.get('arrivalDate')}T${data.get('arrivalTime')}:00+07:00`,
      endsAt: hotel && !packageHours ? `${data.get('departureDate')}T${data.get('departureTime')}:00+07:00` : undefined,
      partySize: Number(data.get('partySize')),
      optionId: selectedOption?.id,
      note: data.get('note'),
    };
    const payload = JSON.stringify(input);
    if (lastAttempt.current?.payload !== payload) lastAttempt.current = { payload, key: requestKey() };
    setPending(true);
    setError('');
    submitting.current = true;
    try {
      await api(path, 'POST', input, { 'Idempotency-Key': lastAttempt.current.key });
      setSent({ startsAt: input.startsAt, partySize: input.partySize, optionName: selectedOption?.name });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'BOOKING_PAUSED') onPaused(cause);
      else setError(cause instanceof Error ? cause.message : 'Không gửi được yêu cầu. Vui lòng thử lại.');
    } finally {
      setPending(false);
      submitting.current = false;
    }
  }

  if (usesTables(info.mode)) return <TableBooking storeName={info.storeName} branchName={info.branchName}
    today={today} pending={pending} error={error} sent={sent} onSubmit={send}
    coverUrl={coverUrl} onCoverError={() => setFailedCover(coverUrl)} optionField={optionField}/>;

  return <div className="booking-public-grid">
    <section className="booking-public-intro">
      <span className="booking-public-icon"><CalendarDays size={26} aria-hidden="true"/></span>
      <p className="booking-store-name">{info.storeName}</p>
      <h1>{t(title)}</h1>
      <p className="booking-branch-name"><MapPin size={17} aria-hidden="true"/>{info.branchName}</p>
      <p className="muted">{t("Chi nhánh sẽ liên hệ qua số điện thoại bạn cung cấp để xác nhận.")}</p>
      {coverUrl && <img className="booking-public-cover" src={coverUrl} alt="" decoding="async" onError={() => setFailedCover(coverUrl)}/>}
    </section>
    {sent ? <section className="card booking-public-card" role="status">
      <span className="booking-public-icon"><Check size={26} aria-hidden="true"/></span>
      <h2>{t("Đã gửi yêu cầu đặt trước")}</h2>
      <p>{t("Yêu cầu đang chờ chi nhánh xác nhận.")}</p>
      {sent.optionName && <p>{t("Đã chọn {0}", sent.optionName)}</p>}
    </section> : <section className="card booking-public-card">
      <h2>{t("Thông tin đặt trước")}</h2>
      {ticketOptionsUnavailable ? <p>{t("Hiện chưa có loại vé để đặt.")}</p> : <form onSubmit={send}>
        {optionField}
        <div className="booking-field-grid">
          <label>{t("Họ và tên")}<input name="guestName" autoComplete="name" required maxLength={120}/></label>
          <label>{t("Số điện thoại")}<input name="phone" type="tel" autoComplete="tel" required maxLength={32}/></label>
        </div>
        <div className="booking-field-grid">
          <label>{t(hotel ? "Ngày nhận phòng" : "Ngày đến")}<input name="arrivalDate" type="date" min={today} required/></label>
          <label>{t(hotel ? "Giờ nhận phòng" : "Giờ đến")}<input name="arrivalTime" type="time" required/></label>
        </div>
        {hotel && !packageHours && <div className="booking-field-grid">
          <label>{t("Ngày trả phòng")}<input name="departureDate" type="date" min={today} required/></label>
          <label>{t("Giờ trả phòng")}<input name="departureTime" type="time" required/></label>
        </div>}
        {packageHours && <small>{t("Giờ trả phòng được tính theo thời lượng của gói.")}</small>}
        <small>{t("Thời gian theo giờ Việt Nam.")}</small>
        <label>{t(tickets ? "Số vé" : "Số khách")}<input name="partySize" type="number" min={1} max={100} defaultValue={1} required/></label>
        <label>{t("Ghi chú (không bắt buộc)")}<textarea name="note" rows={3} maxLength={500}/></label>
        {error && <p className="error" role="alert">{t(error)}</p>}
        <button className="button" type="submit" disabled={pending}>{t(pending ? "Đang gửi…" : "Gửi yêu cầu đặt trước")}
          <ArrowRight size={17} aria-hidden="true"/></button>
      </form>}
    </section>}
  </div>;
}
