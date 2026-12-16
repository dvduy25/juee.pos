'use client';

import { useLanguage } from '@/i18n/language';
import { useState } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { currency, date, submit, value, vietnamLocalTime } from '@/lib/format';
import { paymentMethodLabels, ServicePaymentField, type PaymentMethod } from '@/features/dashboard/service-payment';
import { readStaffPayRate, StaffPayRateFields, type StaffPayRate as Rate } from './staff-pay-rate';

type Period = { from: string; to: string };
type Worker = { id: string; name: string; position?: string; archivedAt?: string };
type Line = Omit<Rate, 'effectiveOn'> & { day: string; label: string; attendanceIds: string[]; regularMinutes: number;
  overtimeMinutes: number; baseAmount: number; overtimeAmount: number };
type Preview = { employee: Worker; lines: Line[]; rates: Rate[]; amount: number; baseAmount: number; overtimeAmount: number;
  regularMinutes: number; overtimeMinutes: number; unapprovedOvertimeMinutes?: number; revision: string;
  pendingCameraReviews?: number;
  skipped: { alreadyPaid: number; open: number; noRate: number; outsideApproval?: number; invalid: number } };
type Payment = Period & { id: string; paidAt: string; amount: number; method: PaymentMethod };

const dayLabel = (day: string) => day.split('-').reverse().join('/');
const duration = (minutes: number) => `${Math.floor(minutes / 60)} giờ${minutes % 60 ? ` ${minutes % 60} phút` : ''}`;
const rateUnit = (unit: Rate['unit']) => unit === 'HOUR' ? 'giờ' : 'ca';

export function StaffPayroll() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const today = vietnamLocalTime().slice(0, 10);
  const [period, setPeriod] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [workerId, setWorkerId] = useState('');
  const valid = !!period.from && !!period.to && period.from <= period.to && period.to <= today &&
    (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 < 62;
  const workers = useData<Worker[]>(`/payroll/workers?${new URLSearchParams({ ...period, page: String(page), q: search })}`, undefined, valid);
  return <>
    <Panel title={`Tính lương · ${branch.name}`}>
      <div className="company-filters">
        <label>{t("Từ ngày")}<input type="date" min="1970-01-01" max={today} value={period.from}
          onChange={event => { setPeriod({ ...period, from: event.target.value }); setPage(1); }}/></label>
        <label>{t("Đến ngày")}<input type="date" min="1970-01-01" max={today} value={period.to}
          onChange={event => { setPeriod({ ...period, to: event.target.value }); setPage(1); }}/></label>
        <label>{t("Tìm nhân viên")}<input type="search" value={search} maxLength={120} placeholder={t("Tên hoặc chức vụ")}
          onChange={event => { setSearch(event.target.value); setPage(1); }}/></label>
      </div>
      {valid ? <State query={workers} empty={workers.data?.length === 0}/> :
        <p className="notice">{t("Chọn kỳ tối đa 62 ngày, đến hết hôm nay.")}</p>}
      {valid && workers.data?.map(worker => <div className="list-row" key={worker.id}>
        <div><strong>{worker.name}</strong>{worker.position && <small>{worker.position}</small>}
          {worker.archivedAt && <small>{t("Hồ sơ đã lưu trữ")}</small>}</div>
        <button type="button" className="plain" aria-pressed={worker.id === workerId} onClick={() => setWorkerId(worker.id)}>
          {worker.id === workerId ? t("Đang xem") : t("Xem bảng lương")}
        </button>
      </div>)}
      {valid && (page > 1 || workers.data?.length === 50) && <Pager page={page} full={workers.data?.length === 50} onChange={setPage}/>}
    </Panel>
    {valid && workerId && <EmployeePayroll key={workerId} workerId={workerId} period={period}/>}
  </>;
}

function EmployeePayroll({ workerId, period }: { workerId: string; period: Period }) {
  const { t } = useLanguage();
  const { role } = useBusiness();
  const [editing, setEditing] = useState<Rate | 'new'>();
  const [paying, setPaying] = useState(false);
  const [notice, setNotice] = useState('');
  const [paymentId, setPaymentId] = useState<string>();
  const [page, setPage] = useState(1);
  const path = `/payroll/${workerId}`;
  const query = useData<Preview>(`${path}?${new URLSearchParams(period)}`);
  const history = useData<Payment[]>(`${path}/payments?page=${page}`);
  const data = query.data;
  const manage = role === 'OWNER' || role === 'MANAGER';
  const warnings = data && [
    [data.skipped.open, 'ca/lượt chưa kết thúc'], [data.skipped.noRate, 'ca/lượt thiếu đơn giá'],
    [data.skipped.invalid, 'ca/lượt thiếu thời gian tính lương'],
    [data.skipped.alreadyPaid, 'ca/lượt đã trả'],
  ].filter(([count]) => !!count).map(([count, label]) => `${count} ${label}`).join(' · ');
  return <>
    <Panel title={data ? `Bảng lương · ${data.employee.name}` : t("Bảng lương")} action={manage && data &&
      <button type="button" className="plain" onClick={() => setEditing('new')}>{t("Cài đơn giá")}</button>}>
      <State query={query}/>
      {notice && <p className="success" role="status">{notice}</p>}
      {data && <>
        <div className="company-metrics">
          <div><small>{t("Lương thường ·")} {duration(data.regularMinutes)}</small><strong>{currency.format(data.baseAmount)}</strong></div>
          <div><small>{t("Tăng ca ·")} {duration(data.overtimeMinutes)}</small><strong>{currency.format(data.overtimeAmount)}</strong></div>
          <div><small>{t("Tổng chưa trả trong kỳ")}</small><strong>{currency.format(data.amount)}</strong></div>
        </div>
        {warnings && <p className="muted">{warnings}.</p>}
        {!!data.skipped.outsideApproval && <p className="notice">{t('{0} lượt ngoài ca đang chờ xác nhận.', data.skipped.outsideApproval)}</p>}
        {!!data.pendingCameraReviews && <p className="notice">{t('{0} lượt camera cần xử lý trong mục Chấm công trước khi chốt lương.', data.pendingCameraReviews)}</p>}
        {!!data.unapprovedOvertimeMinutes && <p className="notice">{t('{0} làm thêm đang chờ duyệt trong mục Chấm công.', duration(data.unapprovedOvertimeMinutes))}</p>}
        {data.lines.length > 0 ? <PayrollLines lines={data.lines}/> : <p className="muted">{t("Chưa có khoản lương chờ trả trong kỳ.")}</p>}
        {manage && data.amount > 0 && <button type="button" className="button" disabled={!!data.pendingCameraReviews}
          onClick={() => setPaying(true)}>{t("Chốt lương")}</button>}
        <details>
          <summary>{t("Lịch sử đơn giá")}</summary>
          {!data.rates.length && <p className="muted">{t("Chưa cài đơn giá.")}</p>}
          {data.rates.map(rate => <div className="list-row" key={rate.effectiveOn}>
            <div><strong>{t("Từ")} {dayLabel(rate.effectiveOn)}</strong><small>{currency.format(rate.rate)}/{rateUnit(rate.unit)}
              {rate.shiftMinutes && ` · ${duration(rate.shiftMinutes)}/ca`}
              {' · '}{t("Tăng ca")} {currency.format(rate.overtimeRate)}{t("/giờ")}</small></div>
            {manage && <button type="button" className="plain" onClick={() => setEditing(rate)}>{t("Sửa")}</button>}
          </div>)}
        </details>
      </>}
    </Panel>
    <Panel title={t("Lịch sử trả lương")}>
      <State query={history} empty={history.data?.length === 0}/>
      {history.data?.map(item => <div className="list-row" key={item.id}>
        <div><strong>{currency.format(item.amount)}</strong><small>{date(item.paidAt)} · {t(paymentMethodLabels[item.method])}</small>
          <small>{t("Kỳ")} {dayLabel(item.from)} – {dayLabel(item.to)}</small></div>
        <button type="button" className="plain" onClick={() => setPaymentId(item.id)}>{t("Xem chi tiết")}</button>
      </div>)}
      {(page > 1 || history.data?.length === 20) && <Pager page={page} full={history.data?.length === 20} onChange={setPage}/>}
    </Panel>
    {editing && <RateEditor path={path} startingDay={period.from} rate={editing === 'new' ? undefined : editing}
      close={() => setEditing(undefined)} saved={() => { setEditing(undefined); setNotice('Đã lưu đơn giá.'); }}/>}
    {paying && data && <PayDialog path={path} period={period} preview={data} close={() => setPaying(false)}
      saved={() => { setPaying(false); setPage(1); setNotice('Đã chốt lương, lập phiếu chi trong Sổ quỹ và ghi chi phí nhân viên trong Thuế & kế toán.'); }}/>}
    {paymentId && <PaymentDetail path={`${path}/payments/${paymentId}`} close={() => setPaymentId(undefined)}/>}
  </>;
}

function PaymentDetail({ path, close }: { path: string; close: () => void }) {
  const { t } = useLanguage();
  return <BusinessDialog title={t("Chi tiết phiếu lương")} close={close}>
    <PayrollReceipt path={path}/>
  </BusinessDialog>;
}

export function PayrollReceipt({ path }: { path: string }) {
  const { t } = useLanguage();
  const query = useData<Payment & { lines: Line[] }>(path);
  const payment = query.data;
  return <>
    <State query={query}/>
    {payment && <>
      <p>{t("Kỳ lương")} {dayLabel(payment.from)} – {dayLabel(payment.to)}</p>
      <p>{date(payment.paidAt)} · {t(paymentMethodLabels[payment.method])} · <strong>{currency.format(payment.amount)}</strong></p>
      <PayrollLines lines={payment.lines}/>
    </>}
  </>;
}

function PayrollLines({ lines }: { lines: Line[] }) {
  const { t } = useLanguage();
  return <div className="table-wrap"><table>
    <thead><tr><th>{t("Ngày công")}</th><th>{t("Thời gian thường")}</th><th>{t("Lương thường")}</th><th>{t("Tăng ca")}</th><th>{t("Tiền tăng ca")}</th></tr></thead>
    <tbody>{lines.map(line => <tr key={line.attendanceIds[0]}>
      <th scope="row">{dayLabel(line.day)}<small>{t(line.label)}</small></th>
      <td>{duration(line.regularMinutes)}{line.shiftMinutes && <small>{t("Chuẩn")} {duration(line.shiftMinutes)}/ca</small>}</td>
      <td>{currency.format(line.baseAmount)}<small>{currency.format(line.rate)}/{rateUnit(line.unit)}</small></td>
      <td>{duration(line.overtimeMinutes)}</td><td>{currency.format(line.overtimeAmount)}<small>{currency.format(line.overtimeRate)}{t("/giờ")}</small></td>
    </tr>)}</tbody>
  </table></div>;
}

function RateEditor({ path, rate, startingDay, close, saved }: { path: string; rate?: Rate; startingDay: string; close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={t("Đơn giá lương")} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, form => {
      void action.send(`${path}/rate`, readStaffPayRate(form), { method: 'PATCH' }).then(result => { if (result) saved(); });
    })}>
      <StaffPayRateFields rate={rate} effectiveOn={rate?.effectiveOn ?? startingDay}/>
      <button type="submit" className="button" disabled={action.pending}>{t("Lưu đơn giá")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function PayDialog({ path, period, preview, close, saved }: { path: string; period: Period; preview: Preview; close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={t("Chốt lương và ghi đã trả")} close={close} pending={action.pending}>
    <p>{preview.employee.name} · {dayLabel(period.from)} – {dayLabel(period.to)}</p>
    <div className="list-row"><span>{t("Số tiền đã trả")}</span><strong>{currency.format(preview.amount)}</strong></div>
    {!!preview.skipped.outsideApproval && <p className="notice">{t('{0} lượt ngoài ca đang chờ xác nhận.', preview.skipped.outsideApproval)}</p>}
    {!!preview.unapprovedOvertimeMinutes && <p className="notice">{t('{0} làm thêm đang chờ duyệt. Số tiền bên trên chỉ gồm giờ thường và giờ làm thêm đã duyệt.',
      duration(preview.unapprovedOvertimeMinutes))}</p>}
    <p className="muted">{t("Sổ quỹ và Thuế & kế toán ghi khoản chi này theo ngày xác nhận.")}</p>
    <form onSubmit={event => submit(event, form => {
      void action.send(`${path}/payments`, { ...period, expectedAmount: preview.amount, expectedRevision: preview.revision,
        method: value(form, 'paymentMethod') }, { idempotent: true }).then(result => { if (result) saved(); });
    })}>
      <ServicePaymentField neutral/>
      <button type="submit" className="button" disabled={action.pending}>{t("Xác nhận chốt lương")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}
