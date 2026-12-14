'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Pin } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { useLanguage } from '@/i18n/language';
import type { WorkspaceMode } from '@/types/business';
import { dashboardHref, navigation, sectionTitle, type Section } from './navigation';

const defaults: Record<WorkspaceMode, Section[]> = {
  RETAIL: ['pos', 'payments', 'today'],
  RESTAURANT: ['tables', 'takeaway', 'kitchen'],
  CAFE: ['tables', 'takeaway', 'kitchen'],
  GYM: ['overview', 'members', 'member-classes'],
  POOL: ['overview', 'members', 'member-visits'],
  HOTEL: ['hotel-rooms', 'hotel-bookings', 'hotel-calendar'],
  TICKETS: ['ticket-sales', 'ticket-admissions', 'table-bookings'],
};
const limit = 3;
const shortLabels: Partial<Record<Section, string>> = {
  takeaway: 'Mang về', 'table-bookings': 'Đặt trước', kitchen: 'Bếp', today: 'Hôm nay',
};

export function MobileShortcuts({ preference, mode, available }: { preference: string; mode: WorkspaceMode; available: Section[] }) {
  const { t } = useLanguage();
  const pathname = usePathname();
  const storageKey = `juee:shortcuts:${preference}`;
  const [saved, setSaved] = useState<Section[]>();
  const [draft, setDraft] = useState<Section[]>();
  useEffect(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (Array.isArray(value)) setSaved(value.slice(0, limit));
    } catch { /* Preferences can be used for the current session. */ }
  }, [storageKey]);
  const pinned = [...new Set(saved ?? [...defaults[mode], ...available])].filter(item => available.includes(item)).slice(0, limit);

  function save() {
    if (!draft) return;
    try { localStorage.setItem(storageKey, JSON.stringify(draft)); } catch {}
    setSaved(draft);
    setDraft(undefined);
  }

  return <><nav className="desk-mobile-shortcuts" aria-label={t('Lối tắt tại quầy')}>
    {pinned.map(section => {
      const { icon: Icon } = navigation[section];
      const href = dashboardHref(section);
      const label = t(sectionTitle(section, mode));
      return <Link href={href} key={section} title={label} aria-label={label} aria-current={pathname === href ? 'page' : undefined}>
        <Icon size={16} aria-hidden="true"/><span>{shortLabels[section] ? t(shortLabels[section]) : label}</span></Link>;
    })}
    <button className="desk-icon" type="button" aria-haspopup="dialog" aria-label={t('Ghim lối tắt')} title={t('Ghim lối tắt')}
      onClick={() => setDraft(pinned)}><Pin size={17} aria-hidden="true"/></button>
    </nav>
    {draft && <BusinessDialog title={t('Ghim lối tắt')} close={() => setDraft(undefined)}>
      <p className="muted">{t('Chọn tối đa 3 mục hay dùng ở chi nhánh này.')}</p>
      <div className="counter-form">{available.map(section => <label key={section} className="check">
        <input type="checkbox" checked={draft.includes(section)} disabled={draft.length === limit && !draft.includes(section)}
          onChange={event => setDraft(event.target.checked ? [...draft, section] : draft.filter(item => item !== section))}/>
        {t(sectionTitle(section, mode))}</label>)}</div>
      <button type="button" className="button" onClick={save}>{t('Lưu lối tắt')}</button>
    </BusinessDialog>}
  </>;
}
