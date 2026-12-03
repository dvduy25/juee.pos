'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, CalendarDays, Check, ChevronDown, MapPin, Minus, Package, Plus, UsersRound } from 'lucide-react';
import { useLanguage } from '@/i18n/language';

export function TableBooking({ storeName, branchName, today, pending, error, sent, onSubmit, coverUrl, onCoverError, optionField }: {
  storeName: string;
  branchName: string;
  today: string;
  pending: boolean;
  error: string;
  sent?: { startsAt: string; partySize: number; optionName?: string };
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  coverUrl?: string;
  onCoverError: () => void;
  optionField?: ReactNode;
}) {
  const { language, t } = useLanguage();
  const [partySize, setPartySize] = useState('1');
  const confirmation = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (sent) confirmation.current?.focus(); }, [sent]);

  function changePartySize(change: number) {
    setPartySize(value => String(Math.max(1, Math.min(100, (Number(value) || 0) + change))));
  }

  return <div className="table-booking">
    <div className={coverUrl ? 'table-booking-venue table-booking-venue--with-cover' : 'table-booking-venue'}>
      <div className="table-booking-venue-copy">
        <p>{storeName}</p>
        <h1>{t("Đặt bàn")}</h1>
        <span><MapPin size={17} aria-hidden="true"/>{branchName}</span>
      </div>
      {coverUrl && <img className="table-booking-photo" src={coverUrl} alt="" decoding="async" onError={onCoverError}/>}
    </div>
    {sent ? <section className="table-booking-panel table-booking-confirmation">
      <span className="table-booking-confirmation-icon"><Check size={25} aria-hidden="true"/></span>
      <h2 tabIndex={-1} ref={confirmation}>{t("Đã gửi yêu cầu đặt bàn")}</h2>
      <p>{t("Chi nhánh sẽ liên hệ qua số điện thoại bạn cung cấp để xác nhận.")}</p>
      <ul className="table-booking-summary">
        <li><CalendarDays size={19} aria-hidden="true"/><time dateTime={sent.startsAt}>{new Intl.DateTimeFormat(
          language === 'en' ? 'en-GB' : 'vi-VN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' },
        ).format(new Date(sent.startsAt))}</time></li>
        <li><UsersRound size={19} aria-hidden="true"/>{t("{0} khách", sent.partySize)}</li>
        {sent.optionName && <li><Package size={19} aria-hidden="true"/>{sent.optionName}</li>}
      </ul>
    </section> : <section className="table-booking-panel" aria-labelledby="table-booking-form-title">
      <h2 id="table-booking-form-title">{t("Thông tin đặt bàn")}</h2>
      <form onSubmit={onSubmit}>
        <fieldset className="table-booking-fields" disabled={pending}>
          <div className="table-booking-datetime" aria-describedby="table-booking-timezone">
            <label>{t("Ngày đến")}<input name="arrivalDate" type="date" min={today} defaultValue={today} required/></label>
            <label>{t("Giờ đến")}<input name="arrivalTime" type="time" required/></label>
          </div>
          <small id="table-booking-timezone">{t("Thời gian theo giờ Việt Nam.")}</small>
          <div className="table-booking-guests">
            <label htmlFor="table-booking-guests">{t("Số khách")}</label>
            <div className="table-booking-stepper">
              <button type="button" aria-label={t("Giảm số khách")} onClick={() => changePartySize(-1)} disabled={Number(partySize) <= 1}>
                <Minus size={17} aria-hidden="true"/>
              </button>
              <input id="table-booking-guests" name="partySize" type="number" min={1} max={100} inputMode="numeric"
                required value={partySize} onChange={event => setPartySize(event.target.value)}/>
              <button type="button" aria-label={t("Tăng số khách")} onClick={() => changePartySize(1)} disabled={Number(partySize) >= 100}>
                <Plus size={17} aria-hidden="true"/>
              </button>
            </div>
          </div>
          {optionField}
        </fieldset>
        <fieldset className="table-booking-contact table-booking-fields" disabled={pending}>
          <legend>{t("Thông tin liên hệ")}</legend>
          <div className="table-booking-contact-grid">
            <label>{t("Họ và tên")}<input name="guestName" autoComplete="name" required maxLength={120}/></label>
            <label>{t("Số điện thoại")}<input name="phone" type="tel" autoComplete="tel" required maxLength={32}/></label>
          </div>
          <details className="table-booking-note">
            <summary>{t("Ghi chú (không bắt buộc)")}<ChevronDown size={16} aria-hidden="true"/></summary>
            <textarea name="note" rows={2} maxLength={500} aria-label={t("Ghi chú (không bắt buộc)")}/>
          </details>
        </fieldset>
        {error && <p className="error" role="alert">{t(error)}</p>}
        <button className="button table-booking-submit" type="submit" disabled={pending}>
          {t(pending ? "Đang gửi…" : "Gửi yêu cầu đặt bàn")}<ArrowRight size={18} aria-hidden="true"/>
        </button>
        <small>{t("Chi nhánh sẽ liên hệ qua số điện thoại bạn cung cấp để xác nhận.")}</small>
      </form>
    </section>}
  </div>;
}
