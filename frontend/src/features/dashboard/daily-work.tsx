'use client';

import Link from 'next/link';
import { ArrowRight, BellRing, CalendarClock, ChefHat, ClipboardCheck, CreditCard, Package, QrCode, Timer, Users, Wallet } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useBusiness, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';

const tasks = [
  { id: 'bookings', label: 'Yêu cầu đặt trước đang chờ', Icon: CalendarClock, href: '/dashboard/table-bookings' },
  { id: 'qr', label: 'Đơn QR chờ duyệt', Icon: QrCode, href: '/dashboard/tables' },
  { id: 'checkout', label: 'Bàn yêu cầu thanh toán', Icon: CreditCard, href: '/dashboard/tables' },
  { id: 'kitchen', label: 'Phiếu bếp còn món chưa ra', Icon: ChefHat, href: '/dashboard/kitchen' },
  { id: 'stockLow', label: 'Mặt hàng sắp hết', Icon: Package, href: '/dashboard/company?tab=warehouse&stock=LOW' },
  { id: 'stockExpiry', label: 'Mặt hàng sắp hết hạn trong 7 ngày', Icon: Timer, href: '/dashboard/company?tab=warehouse&stock=SOON' },
  { id: 'members', label: 'Hội viên sắp hết gói trong 7 ngày', Icon: Users, href: '/dashboard/members?expiring=1' },
  { id: 'shift', label: 'Ca lệch quỹ cần xác nhận', Icon: Wallet, href: '/dashboard/shifts' },
] as const;
type Counts = Partial<Record<typeof tasks[number]['id'], number>>;

export function DailyWork() {
  const { t } = useLanguage();
  const { branch, previewAlert } = useBusiness();
  const query = useData<Counts>('/daily-tasks', 15000);
  const pending = tasks.filter(item => (query.data?.[item.id] ?? 0) > 0);
  return <div className="counter-tools-grid">
    <section className="card counter-tasks" aria-label={t('Việc cần xử lý hôm nay')}>
      <div className="desk-section-header"><div><h2>{branch.name}</h2><p className="muted">{t('Chọn một việc để mở màn hình xử lý.')}</p></div>
        {previewAlert && <button className="plain customer-alert-control" type="button" onClick={previewAlert}>
          <BellRing size={17} aria-hidden="true"/> {t('Thử âm báo')}
        </button>}
      </div>
      <State query={query}/>
      {query.data && !pending.length && <p className="counter-task-empty"><ClipboardCheck size={22} aria-hidden="true"/>{t('Đã xử lý hết việc đang chờ.')}</p>}
      {!!pending.length && <div className="counter-task-grid">{pending.map(({ id, label, Icon, href }) =>
        <Link key={id} className="counter-task" href={href}><span className="desk-shortcut-icon"><Icon size={19} aria-hidden="true"/></span>
          <span><strong>{t(label)}</strong></span><span className="badge warning">{query.data?.[id]}</span><ArrowRight size={16} aria-hidden="true"/>
        </Link>)}</div>}
    </section>
  </div>;
}
