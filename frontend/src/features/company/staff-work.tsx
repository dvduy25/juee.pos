'use client';

import { useLanguage } from '@/i18n/language';
import Link from 'next/link';
import { Clock3, Plus, ScanFace } from 'lucide-react';
import { useState } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { date, submit, value, vietnamDateTimeInput, vietnamLocalTime } from '@/lib/format';
import { usesMemberships } from '@/types/business';
import { employeeName, staffScheduleLabels, StaffDirectory, type Employee } from './staff';
import { StaffPayroll } from './payroll';
import { StaffDevices, staffClockLabels, type DeviceMethod } from './staff-devices';
import { StaffCalendar, type CalendarCounts } from './staff-calendar';
import { StaffFaceCamera, useStaffFaceGallery } from './staff-face-camera';
import { OutsideWorkReview, attendedMinutes, type OutsideWorkRecord } from './staff-outside-work';

const dayMs = 86_400_000;
const vietnamDay = (now = Date.now()) => vietnamLocalTime(now).slice(0, 10);
const addDays = (day: string, count: number) => new Date(Date.parse(day) + count * dayMs).toISOString().slice(0, 10);
const weekdayNumber = (day: string) => new Date(day).getUTCDay();
const weekdays = [[1, 'Thứ Hai'], [2, 'Thứ Ba'], [3, 'Thứ Tư'], [4, 'Thứ Năm'], [5, 'Thứ Sáu'], [6, 'Thứ Bảy'], [0, 'Chủ nhật']] as const;
const minutesPerDay = 24 * 60;
const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function endOfShift(start: string, duration: number) {
  const total = clockMinutes(start) + duration;
  const local = total % minutesPerDay;
  return { time: `${String(Math.floor(local / 60)).padStart(2, '0')}:${String(local % 60).padStart(2, '0')}`,
    overnight: total >= minutesPerDay };
}
type Schedule = { id: string; membershipId: string; staffName: string; title: string; note?: string;
  startsAt: string; endsAt: string; canceledAt?: string; hasAttendance?: boolean;
  state: 'PLANNED' | 'WORKING' | 'ATTENDED' | 'EXPECTED_PRESENT' | 'LEAVE' | 'ABSENT' | 'CANCELED'; leaveReason?: string;
  overtimeApprovedAt?: string; defaultPresent?: boolean;
  attendance?: { firstIn: string; lastOut?: string; open: number; paid?: boolean };
  kind?: 'FIXED' | 'FLEXIBLE'; seriesId?: string; createdCount?: number; updatedCount?: number };
type Attendance = OutsideWorkRecord & { membershipId: string; status: 'OPEN' | 'CLOSED';
  scheduleId?: string; overtimeApproved?: boolean; missedPreviousCheckInAt?: string;
  cameraReview?: 'PENDING' | 'APPROVED' | 'REJECTED';
  checkInMethod?: DeviceMethod | 'MANUAL'; checkOutMethod?: DeviceMethod | 'MANUAL';
  scheduleTitle?: string; scheduledStartsAt?: string; scheduledEndsAt?: string; closeReason?: string };
type RecentPunch = { id: string; staffName: string; at: string; direction: 'IN' | 'OUT'; automatic?: boolean; earlyMinutes?: number; lateMinutes?: number };
type FaceDirection = 'in' | 'out';
const faceClockLabels = { in: 'Quét mặt check-in', out: 'Quét mặt check-out' } as const;

export function StaffWorkspace({ management = false }: { management?: boolean }) {
  return management ? <StaffManagement/> : <StaffClockDesk/>;
}

function StaffManagement() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const [current, setCurrent] = useState('directory');
  const items = [
    { id: 'directory', label: 'Hồ sơ nhân viên' },
    ...(usesMemberships(branch.mode) ? [{ id: 'coaches', label: 'Huấn luyện viên' }] : []),
    { id: 'schedule', label: 'Lịch ca' }, { id: 'attendance', label: 'Chấm công' },
    { id: 'devices', label: 'Máy chấm công' }, { id: 'payroll', label: 'Lương' },
  ];
  return <div className="service-workspace">
    <div className="business-settings-tabs" role="group" aria-label={t("Nhân viên và quản lý")}>
      {items.map(item => <button key={item.id} type="button" className="plain" aria-pressed={item.id === current}
        onClick={() => setCurrent(item.id)}>{t(item.label)}</button>)}
    </div>
    {current === 'directory' && <StaffDirectory/>}
    {current === 'coaches' && <>
      <Link href="/dashboard/member-classes" className="plain">{t("Phân công tại lịch lớp")}</Link>
      <StaffDirectory coaches/>
    </>}
    {current === 'schedule' && <StaffSchedule/>}
    {current === 'attendance' && <><StaffClockDesk/><AttendanceHistory/></>}
    {current === 'devices' && <StaffDevices/>}
    {current === 'payroll' && <StaffPayroll/>}
  </div>;
}

function WeekSelector({ day, change }: { day: string; change: (day: string) => void }) {
  const { t } = useLanguage();
  const jump = (offset: number) => change(new Date(Date.parse(day) + offset * dayMs).toISOString().slice(0, 10));
  return <div className="actions business-filters staff-week">
    <button type="button" className="plain" onClick={() => jump(-7)}>{t("7 ngày trước")}</button>
    <label>{t("Xem từ ngày")}<input type="date" value={day} onChange={event => { if (event.target.value) change(event.target.value); }}/></label>
    <button type="button" className="plain" onClick={() => jump(7)}>{t("7 ngày sau")}</button>
  </div>;
}

function StaffSchedule() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const [day, setDay] = useState(() => vietnamDay());
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Schedule | 'new'>();
  const [cancel, setCancel] = useState<Schedule>();
  const [leave, setLeave] = useState<Schedule>();
  const [exchange, setExchange] = useState<Schedule>();
  const [notice, setNotice] = useState('');
  const calendar = useData<CalendarCounts>(`/staff-calendar?month=${day.slice(0, 7)}&view=branch`, 15000);
  const query = useData<Schedule[]>(`/staff-schedules?day=${day}&view=branch&singleDay=true&page=${page}`, 12000);
  return <Panel title={`Lịch ca · ${branch.name}`} action={<button type="button" className="button" onClick={() => setEditor('new')}>
    <Plus size={17}/> {t("Xếp ca")}
  </button>}>
    <StaffCalendar day={day} today={vietnamDay()} counts={calendar.data} change={next => { setDay(next); setPage(1); }}/>
    <State query={calendar}/>
    <h3>{t("Ca làm ngày")} {day.split('-').reverse().join('/')}</h3>
    {notice && <p className="success" role="status">{notice}</p>}
    <State query={query} empty={query.data?.length === 0}/>
    {query.data?.map(item => <div className="list-row service-list-row" key={item.id}>
      <div><strong>{item.title}</strong><small>{item.staffName}</small>
        <small>{date(item.startsAt)} – {date(item.endsAt)}</small>
        <small>{item.kind === 'FLEXIBLE' ? t("Ca linh động") : t("Ca cố định")}</small>
        {item.attendance && <small>{t("Vào")} {date(item.attendance.firstIn)}
          {item.attendance.lastOut && !item.attendance.open ? ` · Ra ${date(item.attendance.lastOut)}` : ''}</small>}
        {item.leaveReason && <small>{t("Lý do nghỉ:")} {item.leaveReason}</small>}
        {item.note && <small>{item.note}</small>}</div>
      <div className="actions">
        <span className={`badge${item.state === 'LEAVE' || item.state === 'ABSENT' ? ' warning' : ''}`}>{t(shiftStates[item.state])}</span>
        {!item.canceledAt && item.state !== 'LEAVE' && <OvertimeControl scheduleId={item.id}
          membershipId={item.membershipId} staffName={item.staffName} approved={!!item.overtimeApprovedAt} paid={item.attendance?.paid}/>}
        {!item.canceledAt && !item.hasAttendance && <button type="button" className="plain" onClick={() => setLeave(item)}>
          {item.state === 'LEAVE' ? t("Bỏ nghỉ") : t("Ghi nghỉ")}
        </button>}
        {canExchangeShift(item) && <>
          <button type="button" className="plain" onClick={() => setEditor(item)}>{t("Sửa ca")}</button>
          <button type="button" className="plain" onClick={() => setExchange(item)}>{t("Đổi ca")}</button>
          <button type="button" className="plain member-delete" onClick={() => setCancel(item)}>{t("Hủy ca")}</button>
        </>}
      </div>
    </div>)}
    <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>
    <UnscheduledAttendance key={day} day={day} view="branch"/>
    {editor && <ScheduleEditor item={editor === 'new' ? undefined : editor} day={day} close={() => setEditor(undefined)} saved={next => {
      setNotice(next.createdCount && next.createdCount > 1 ? `Đã xếp ${next.createdCount} ca.` :
        next.updatedCount && next.updatedCount > 1 ? `Đã cập nhật ${next.updatedCount} ca.` : 'Đã lưu ca làm.');
      setDay(vietnamLocalTime(next.startsAt).slice(0, 10)); setPage(1); setEditor(undefined);
    }}/>}
    {cancel && <CancelSchedule item={cancel} close={() => setCancel(undefined)}/>}
    {leave && <LeaveSchedule item={leave} close={() => setLeave(undefined)}/>}
    {exchange && <ExchangeSchedule item={exchange} close={() => setExchange(undefined)} saved={() => {
      setExchange(undefined); setNotice('Đã cập nhật người làm ca.');
    }}/>}
  </Panel>;
}

const shiftStates: Record<Schedule['state'], string> = {
  PLANNED: 'Đã xếp', WORKING: 'Đang làm', ATTENDED: 'Đã chấm công', EXPECTED_PRESENT: 'Có mặt mặc định', LEAVE: 'Nghỉ làm', ABSENT: 'Vắng mặt', CANCELED: 'Đã hủy',
};

function canExchangeShift(item: Schedule) {
  return !item.canceledAt && !item.hasAttendance && item.state !== 'LEAVE' && Date.parse(item.endsAt) > Date.now();
}

function ExchangeSchedule({ item, close, saved }: { item: Schedule; close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const action = useAction();
  const [swap, setSwap] = useState(true);
  const [day, setDay] = useState(() => vietnamLocalTime(item.startsAt).slice(0, 10));
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState('');
  const staff = useData<Employee[]>(`/staff?branch=${branch.id}&status=active&page=${page}&q=${encodeURIComponent(search)}`, undefined, !swap);
  const shifts = useData<Schedule[]>(`/staff-schedules?day=${day}&view=branch&singleDay=true&page=${page}`, undefined, swap && !!day);
  const query = swap ? shifts : staff;
  const options = swap ? (shifts.data ?? []).filter(shift => shift.membershipId !== item.membershipId && canExchangeShift(shift))
    .map(shift => ({ id: shift.id, membershipId: shift.membershipId, label: `${shift.staffName} · ${shift.title} · ${date(shift.startsAt)} – ${date(shift.endsAt)}` })) :
    (staff.data ?? []).filter(employee => employee.id !== item.membershipId)
      .map(employee => ({ id: employee.id, membershipId: employee.id, label: employeeName(employee) }));
  const selected = options.find(option => option.id === selectedId);
  return <BusinessDialog title={t("Đổi ca")} close={close} pending={action.pending}>
    <p><strong>{item.staffName}</strong> · {item.title} · {date(item.startsAt)} – {date(item.endsAt)}</p>
    <form onSubmit={event => submit(event, () => {
      if (!selected) return;
      void action.send(`/staff-schedules/${item.id}/exchange`, {
        expectedMembershipId: item.membershipId,
        ...(swap ? { otherScheduleId: selected.id, otherMembershipId: selected.membershipId } : { membershipId: selected.membershipId }),
      }, { method: 'PATCH' }).then(result => { if (result) saved(); });
    })}>
      <label>{t("Hình thức")}<select value={swap ? 'swap' : 'replace'} onChange={event => {
        setSwap(event.target.value === 'swap'); setSelectedId(''); setPage(1);
      }}><option value="swap">{t("Hoán đổi hai ca")}</option><option value="replace">{t("Chọn người làm thay")}</option></select></label>
      {swap ? <label>{t("Ngày của ca muốn đổi")}<input type="date" value={day} required onChange={event => {
        setDay(event.target.value); setSelectedId(''); setPage(1);
      }}/></label> : <label>{t("Tìm nhân viên")}<input type="search" value={search} maxLength={120} onChange={event => {
        setSearch(event.target.value); setSelectedId(''); setPage(1);
      }}/></label>}
      <State query={query} empty={query.isSuccess && !options.length}/>
      <label>{swap ? t("Ca muốn đổi") : t("Người làm thay")}<select value={selected?.id ?? ''} required onChange={event => setSelectedId(event.target.value)}>
        <option value="">{swap ? t("Chọn ca của nhân viên khác") : t("Chọn nhân viên")}</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select></label>
      {(page > 1 || query.data?.length === 50) && <Pager page={page} full={query.data?.length === 50} onChange={next => {
        setPage(next); setSelectedId('');
      }}/>}
      <button type="submit" className="button" disabled={action.pending || !selected}>{swap ? t("Xác nhận đổi ca") : t("Xác nhận người làm thay")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function UnscheduledAttendance({ day, view }: { day: string; view: string }) {
  const { t } = useLanguage();
  const [page, setPage] = useState(1);
  const query = useData<Attendance[]>(`/staff-attendance?day=${day}&view=${view}&unscheduled=true&page=${page}`, 12000);
  return <>
    <State query={query}/>
    {!!query.data?.length && <>
      <h3>{t("Chấm công ngoài lịch ca")}</h3>
      {query.data.map(item => <div className="list-row" key={item.id}>
        <div><strong>{item.staffName}</strong><small>{t("Vào")} {date(item.checkedInAt)}
          {item.checkedOutAt && ` · ${t('Ra')} ${date(item.checkedOutAt)}`}</small>
          {item.autoClosedAt && <small>{t('Quên check-out · Đã tự đóng lượt')}</small>}
        </div>
        <div className="actions member-face-actions"><OutsideWorkReview item={item}/></div>
      </div>)}
    </>}
    {(page > 1 || query.data?.length === 50) && <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>}
  </>;
}

function LeaveSchedule({ item, close }: { item: Schedule; close: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const clearing = item.state === 'LEAVE';
  return <BusinessDialog title={clearing ? t("Bỏ trạng thái nghỉ làm") : t("Ghi nghỉ làm")} close={close} pending={action.pending}>
    <p><strong>{item.staffName}</strong> · {item.title} · {date(item.startsAt)}</p>
    <form onSubmit={event => submit(event, form => void action.send(`/staff-schedules/${item.id}/leave`,
      { reason: clearing ? null : value(form, 'reason') }, { method: 'PATCH' }).then(result => { if (result) close(); }))}>
      {!clearing && <label>{t("Lý do nghỉ")}<input name="reason" maxLength={120} required/></label>}
      <button type="submit" className="button" disabled={action.pending}>{clearing ? t("Xác nhận bỏ nghỉ") : t("Lưu nghỉ làm")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function ScheduleEditor({ item, day, close, saved }: { item?: Schedule; day: string; close: () => void; saved: (item: Schedule) => void }) {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const action = useAction();
  const [search, setSearch] = useState('');
  const [member, setMember] = useState(item?.membershipId ?? '');
  const [kind, setKind] = useState<NonNullable<Schedule['kind']>>(item?.kind ?? 'FIXED');
  const today = vietnamDay();
  const start = item && vietnamLocalTime(item.startsAt);
  const end = item && vietnamLocalTime(item.endsAt);
  const selectedDay = start?.slice(0, 10) ?? day;
  const calendarDay = selectedDay < today ? today : selectedDay;
  const [startTime, setStartTime] = useState(start?.slice(11, 16) ?? '08:00');
  const [endOverride, setEndOverride] = useState(end ? { time: end.slice(11, 16), overnight: end.slice(0, 10) !== selectedDay } : undefined);
  const [firstDay, setFirstDay] = useState(calendarDay);
  const [scheduleType, setScheduleType] = useState<Employee['scheduleType']>();
  const [weeklyEnd, setWeeklyEnd] = useState('');
  const [chosenDays, setChosenDays] = useState<number[]>();
  const fixed = !item && (scheduleType ?? kind) === 'FIXED';
  const variableWeek = !item && scheduleType === 'FLEXIBLE';
  const weekly = fixed || variableWeek;
  const fixedSeries = kind === 'FIXED' && !!item?.seriesId && item.defaultPresent !== false;
  const weeklyMax = addDays(firstDay, (7 - weekdayNumber(firstDay)) % 7);
  const anchorDay = fixed ? calendarDay : variableWeek ? firstDay : selectedDay;
  const selectedDays = chosenDays ?? [weekdayNumber(anchorDay)];
  const firstWeekdayOffset = weekly && selectedDays.length ?
    Math.min(...selectedDays.map(weekday => (weekday - weekdayNumber(anchorDay) + 7) % 7)) : 0;
  const shiftTerms = useData<{ shiftMinutes: number | null }>(
    `/staff-schedules/shift-duration?membershipId=${member}&on=${addDays(anchorDay, firstWeekdayOffset)}`, undefined, !!member);
  const standard = shiftTerms.data?.shiftMinutes;
  const plannedEnd = endOverride ?? (standard && startTime ? endOfShift(startTime, standard) : { time: '12:00', overnight: false });
  const plannedMinutes = clockMinutes(plannedEnd.time) - clockMinutes(startTime) + (plannedEnd.overnight ? minutesPerDay : 0);
  const employees = useData<Employee[]>(`/staff?branch=${branch.id}&status=active&q=${encodeURIComponent(search)}`, undefined, !fixedSeries);
  const options = employees.data ?? [];
  return <BusinessDialog title={item ? t("Sửa ca làm") : t("Xếp ca làm")} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, form => {
      if (!member) return;
      const endOffset = plannedEnd.overnight ? 1 : 0;
      const endTime = plannedEnd.time;
      const firstEnd = vietnamDateTimeInput(`${addDays(anchorDay, endOffset)}T${endTime}`);
      const startDay = fixed && Date.parse(firstEnd) <= Date.now() ? addDays(anchorDay, 1) : anchorDay;
      const endDay = addDays(startDay, endOffset);
      void action.send<Schedule>(item ? `/staff-schedules/${item.id}` : '/staff-schedules', {
        membershipId: member, title: value(form, 'title'), note: value(form, 'note'),
        startsAt: vietnamDateTimeInput(`${startDay}T${startTime}`),
        endsAt: vietnamDateTimeInput(`${endDay}T${endTime}`), kind,
        ...(weekly && { weeklyThrough: fixed ? addDays(startDay, 363) : weeklyEnd || weeklyMax, weekdays: selectedDays }),
        ...(fixedSeries && { applyFollowing: true }),
      }, { method: item ? 'PATCH' : 'POST' }).then(result => { if (result) saved(result); });
    })}>
      {fixedSeries ? <p>{t("Nhân viên")} <strong>{item?.staffName}</strong></p> : <>
        <label>{t("Tìm nhân viên")}<input type="search" maxLength={120} value={search} placeholder={t("Tìm theo tên hoặc email")}
        onChange={event => setSearch(event.target.value)}/></label>
        <State query={employees} empty={employees.isSuccess && !options.length}/>
        <label>{t("Nhân viên")}<select value={member} onChange={event => {
          const next = event.target.value;
          setMember(next);
          const preferred = options.find(option => option.id === next)?.scheduleType;
          setScheduleType(preferred);
          if (!item && preferred) setKind(preferred);
          if (!item) setEndOverride(undefined);
          setFirstDay(calendarDay); setWeeklyEnd(''); setChosenDays(undefined);
        }} required>
          <option value="">{t("Chọn nhân viên")}</option>
          {member && !options.some(option => option.id === member) && <option value={member}>{item?.membershipId === member ? item.staffName : t("Nhân viên đã chọn")}</option>}
          {options.map(option => <option key={option.id} value={option.id}>{employeeName(option)}
            {option.scheduleType && ` · ${t(staffScheduleLabels[option.scheduleType])}`}{option.position && ` · ${option.position}`}</option>)}
        </select></label>
      </>}
      <label>{t("Tên ca")}<input name="title" maxLength={120} required defaultValue={item?.title} placeholder={t("Ví dụ: Ca sáng")}/></label>
      {(!scheduleType || item) && <label>{t("Kiểu ca")}<select value={kind} disabled={!!item} onChange={event => setKind(event.target.value as NonNullable<Schedule['kind']>)}>
        <option value="FIXED">{t("Ca cố định")}</option><option value="FLEXIBLE">{t("Ca linh động")}</option>
      </select></label>}
      {weekly ? <>
        {variableWeek && <div className="columns">
          <label>{t('Từ ngày')}<input type="date" value={firstDay} min={today} required onChange={event => {
            if (event.target.value) { setFirstDay(event.target.value); setWeeklyEnd(''); }
          }}/></label>
          <label>{t('Đến ngày')}<input type="date" value={weeklyEnd || weeklyMax} min={firstDay} max={weeklyMax} required
            onChange={event => setWeeklyEnd(event.target.value)}/></label>
        </div>}
        <fieldset><legend>{t('Ngày làm việc trong tuần')}</legend>
          <div className="actions staff-weekdays">
            {weekdays.map(([number, label]) => <label key={number} className="check">
              <input type="checkbox" checked={selectedDays.includes(number)} onChange={event =>
                setChosenDays(event.target.checked ? [...selectedDays, number] : selectedDays.filter(day => day !== number))}/>{t(label)}
            </label>)}
          </div>
        </fieldset>
        <small>{t(fixed ? 'Ca cố định lặp theo các ngày đã chọn trong 52 tuần.' :
          'Lịch không cố định áp dụng cho các ngày đã chọn trong tuần này.')}</small>
      </> : <>
        <p>{t("Ngày làm việc")} <strong>{selectedDay.split('-').reverse().join('/')}</strong></p>
        {fixedSeries && <small>{t("Áp dụng từ ngày này cho các ca sau trong cùng lịch chưa chấm công.")}</small>}
      </>}
      <div className="columns">
        <label>{t("Giờ bắt đầu")}<input type="time" name="startsAt" value={startTime} required onChange={event => {
          setStartTime(event.target.value);
          if (standard) setEndOverride(undefined);
        }}/></label>
        <label>{t("Giờ kết thúc")}<input type="time" name="endsAt" value={plannedEnd.time} required
          onChange={event => setEndOverride({ ...plannedEnd, time: event.target.value })}/></label>
      </div>
      <label className="check"><input type="checkbox" name="overnight" checked={plannedEnd.overnight}
        onChange={event => setEndOverride({ ...plannedEnd, overnight: event.target.checked })}/>
        {t("Kết thúc vào ngày hôm sau")}</label>
      {standard && <small>{t('Ca chuẩn {0} giờ {1} phút.', Math.floor(standard / 60), standard % 60)}
        {startTime && plannedEnd.time && plannedMinutes > 0 && plannedMinutes !== standard &&
          ` ${t('Thời lượng đã chọn {0} giờ {1} phút.', Math.floor(plannedMinutes / 60), plannedMinutes % 60)}`}</small>}
      <State query={shiftTerms}/>
      <label>{t("Ghi chú")}<textarea name="note" maxLength={500} defaultValue={item?.note}/></label>
      <button type="submit" className="button" disabled={action.pending || shiftTerms.isLoading || !member || (weekly && !selectedDays.length)}>{t("Lưu ca làm")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function CancelSchedule({ item, close }: { item: Schedule; close: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [series, setSeries] = useState(false);
  return <BusinessDialog title={t("Hủy ca làm")} close={close} pending={action.pending}>
    <p>{t("Hủy ca")} <strong>{item.title}</strong> {t("của")} {item.staffName}{t(", bắt đầu lúc")} {date(item.startsAt)}?</p>
    {item.seriesId && <label className="check"><input type="checkbox" checked={series} onChange={event => setSeries(event.target.checked)}/>
      {t("Hủy cả các ca sau chưa có chấm công trong lịch lặp này")}</label>}
    <button type="button" className="button" disabled={action.pending} onClick={() =>
      void action.send(`/staff-schedules/${item.id}${series ? '?series=true' : ''}`, undefined, { method: 'DELETE' })
        .then(result => { if (result) close(); })}>{t("Xác nhận hủy ca")}</button>
    {action.feedback}
  </BusinessDialog>;
}

function StaffClockDesk() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const action = useAction();
  const recent = useData<RecentPunch[]>('/staff-clock/recent', 10000);
  const [direction, setDirection] = useState<FaceDirection>();
  const gallery = useStaffFaceGallery(!!direction);
  const [last, setLast] = useState<{ direction: FaceDirection; attendance: Attendance }>();
  return <Panel title={t('Quầy chấm công · {0}', branch.name)}>
    <div className="actions staff-clock-buttons">
      {(['in', 'out'] as const).map(next => <button key={next} type="button" className={next === 'in' ? 'button' : 'plain'}
        aria-haspopup="dialog" onClick={() => { action.clearFeedback(); setLast(undefined); setDirection(next); }}>
        <ScanFace size={20} aria-hidden="true"/> {t(faceClockLabels[next])}
      </button>)}
    </div>
    {last && <div role="status">
      <p className="success">{t(last.attendance.autoClosedAt ? '{0} đã được hệ thống check-out.' :
        last.direction === 'in' ? '{0} đã check-in.' : '{0} đã check-out.', last.attendance.staffName)}</p>
      {last.attendance.missedPreviousCheckInAt && <p className="notice">
        {t('Bạn quên check-out lượt vào ca lúc {0}. Hệ thống đã tự đóng lượt đó.', date(last.attendance.missedPreviousCheckInAt))}</p>}
      {!last.attendance.scheduleId && !last.attendance.outsideWorkApprovedAt && <p className="notice">{t('Lượt ngoài ca đang chờ quản lý xác nhận.')}</p>}
    </div>}
    <section className="staff-clock-recent">
      <h3>{t('Chấm công gần đây')}</h3>
      <State query={recent}/>
      {recent.data?.length === 0 && <p className="muted">{t('Chưa có lượt chấm công trong 24 giờ qua.')}</p>}
      {!!recent.data?.length && <ol className="staff-clock-recent-list">
        {recent.data.map(item => <li key={item.id} className="list-row service-list-row">
          <div><strong>{item.staffName}</strong><small><time dateTime={item.at}>{date(item.at)}</time></small></div>
          <div className="actions member-face-actions">
            <span className={item.automatic ? 'badge warning' : 'badge'}>
              {t(item.automatic ? 'Check-out tự động' : item.direction === 'IN' ? 'Check-in' : 'Check-out')}
            </span>
            {item.earlyMinutes !== undefined && <span className="badge warning">
              {t(item.earlyMinutes === 0 ? 'Ra sớm dưới 1 phút' : 'Ra sớm {0} phút', item.earlyMinutes)}
            </span>}
            {item.lateMinutes !== undefined && <span className="badge warning">
              {item.direction === 'OUT'
                ? t(item.lateMinutes === 0 ? 'Ra muộn dưới 1 phút' : 'Ra muộn {0} phút', item.lateMinutes)
                : t(item.lateMinutes === 0 ? 'Muộn dưới 1 phút' : 'Muộn {0} phút', item.lateMinutes)}
            </span>}
          </div>
        </li>)}
      </ol>}
    </section>
    {direction && <BusinessDialog title={t(faceClockLabels[direction])} close={() => setDirection(undefined)}
      pending={action.pending} className="member-face-dialog">
      <StaffFaceCamera gallery={gallery} resetError={action.clearFeedback} record={async profile => {
        const result = await action.send<Attendance>('/staff-clock/face-punch', {
          employeeId: profile.id, photoVersion: profile.photoVersion, direction: direction === 'in' ? 'IN' : 'OUT',
        }, { idempotent: true });
        if (!result) return false;
        setLast({ direction, attendance: result });
        setDirection(undefined);
        return true;
      }}/>
      {action.feedback}
    </BusinessDialog>}
  </Panel>;
}

function AttendanceHistory() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const [day, setDay] = useState(() => vietnamDay(Date.now() - 6 * dayMs));
  const [page, setPage] = useState(1);
  const [closing, setClosing] = useState<Attendance>();
  const [checkingIn, setCheckingIn] = useState(false);
  const [notice, setNotice] = useState('');
  const query = useData<Attendance[]>(`/staff-attendance?day=${day}&view=branch&page=${page}`, 10000);
  return <Panel title={t('Lịch sử chấm công · {0}', branch.name)} action={
    <button type="button" className="plain" aria-haspopup="dialog" onClick={() => { setNotice(''); setCheckingIn(true); }}>
      <Clock3 size={17} aria-hidden="true"/> {t('Check-in thủ công')}
    </button>}>
    {notice && <p className="success" role="status">{t(notice)}</p>}
    <WeekSelector day={day} change={next => { setDay(next); setPage(1); }}/>
    <State query={query} empty={query.data?.length === 0}/>
    {query.data?.map(item => {
      const minutes = attendedMinutes(item);
      return <div className="list-row service-list-row" key={item.id}>
        <div><strong>{item.staffName}</strong><small>{item.scheduleTitle ?? t('Ngoài lịch ca')}</small>
          <small>{t("Vào")} {date(item.checkedInAt)} · {t(staffClockLabels[item.checkInMethod ?? 'MANUAL'])}</small>
          {item.checkedOutAt && <small>{t('Ra')} {date(item.checkedOutAt)} · {t(item.autoClosedAt ?
            'Quên check-out · Đã tự đóng lượt' : staffClockLabels[item.checkOutMethod ?? 'MANUAL'])}</small>}
          {item.closeReason && <small>{t("Lý do đóng hộ:")} {item.closeReason}</small>}
        </div>
        <div className="actions member-face-actions">
          <span className="badge">{minutes === undefined ? t("Đang làm") : `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`}</span>
          {item.cameraReview && <CameraPunchReview item={item}/>}
          {!item.scheduleId && <OutsideWorkReview item={item}/>}
          {item.scheduleId && item.overtimeApproved !== undefined && <OvertimeControl scheduleId={item.scheduleId}
            membershipId={item.membershipId} staffName={item.staffName} approved={item.overtimeApproved} paid={!!item.payrollPaymentId}/>}
          {item.status === 'OPEN' && <button type="button" className="plain" aria-haspopup="dialog"
            onClick={() => { setNotice(''); setClosing(item); }}>{t('Check-out thủ công')}</button>}
        </div>
      </div>;
    })}
    <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>
    {checkingIn && <CheckInEmployee close={() => setCheckingIn(false)} saved={() => {
      setDay(vietnamDay(Date.now() - 6 * dayMs)); setPage(1); setCheckingIn(false); setNotice('Đã check-in.');
    }}/>}
    {closing && <CloseAttendance item={closing} close={() => setClosing(undefined)}
      saved={() => { setClosing(undefined); setNotice('Đã check-out.'); }}/>}
  </Panel>;
}

function CameraPunchReview({ item }: { item: Attendance }) {
  const { t } = useLanguage();
  const action = useAction();
  const [open, setOpen] = useState(false);
  if (item.cameraReview === 'APPROVED') return <span className="badge">{t('Đã xác nhận chấm công qua camera')}</span>;
  if (item.cameraReview === 'REJECTED') return <span className="badge">{t('Lượt camera đã bị loại khỏi bảng lương')}</span>;
  function review(decision: 'APPROVED' | 'REJECTED') {
    void action.send(`/staff-attendance/${item.id}/camera-review`, { decision }, { method: 'PATCH' })
      .then(result => { if (result) setOpen(false); });
  }
  return <>
    <span className="badge">{t('Chờ xác nhận chấm công qua camera')}</span>
    {item.status === 'CLOSED' && <button type="button" className="plain" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t('Xem xét lượt chấm công')}
    </button>}
    {open && <BusinessDialog title={t('Xác nhận chấm công qua camera')} close={() => setOpen(false)} pending={action.pending}>
      <p><strong>{item.staffName}</strong> · {date(item.checkedInAt)} – {item.checkedOutAt && date(item.checkedOutAt)}</p>
      <p className="muted">{t('Đối chiếu nhân viên và giờ vào, giờ ra trước khi đưa lượt chấm công vào bảng lương.')}</p>
      <div className="actions">
        <button type="button" className="button" disabled={action.pending} onClick={() => review('APPROVED')}>{t('Xác nhận lượt')}</button>
        <button type="button" className="plain" disabled={action.pending} onClick={() => review('REJECTED')}>{t('Loại khỏi bảng lương')}</button>
      </div>
      {action.feedback}
    </BusinessDialog>}
  </>;
}

function OvertimeControl({ scheduleId, membershipId, staffName, approved, paid }: {
  scheduleId: string; membershipId: string; staffName: string; approved: boolean; paid?: boolean;
}) {
  const { t } = useLanguage();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const label = approved ? 'Thu hồi duyệt tăng ca' : 'Duyệt tăng ca';
  return <>
    {approved && <span className="badge">{t('Đã duyệt tăng ca')}</span>}
    {!paid && <button className="plain" type="button" aria-haspopup="dialog" onClick={() => {
      action.clearFeedback(); setOpen(true);
    }}>{t(label)}</button>}
    {open && <BusinessDialog title={t(label)} close={() => setOpen(false)} pending={action.pending}>
      <p><strong>{staffName}</strong></p>
      <p className="muted">{t(approved ? 'Phần giờ vượt ca sẽ được bỏ khỏi bảng lương chưa chốt.' :
        'Phần giờ vượt ca thực tế sẽ được tính vào lương theo đơn giá tăng ca.')}</p>
      {action.feedback}
      <button type="button" className="button" disabled={action.pending} onClick={() => {
        void action.send(`/staff-schedules/${scheduleId}/overtime`, { approved: !approved, expectedMembershipId: membershipId }, { method: 'PATCH' })
          .then(result => { if (result) setOpen(false); });
      }}>{t('Xác nhận')}</button>
    </BusinessDialog>}
  </>;
}

function CheckInEmployee({ close, saved }: { close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const action = useAction();
  const [search, setSearch] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const employees = useData<Employee[]>(`/staff?branch=${branch.id}&status=active&q=${encodeURIComponent(search)}`);
  return <BusinessDialog title={t('Check-in thủ công')} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, () => {
      if (!employeeId) return;
      void action.send('/staff-clock/check-in', { employeeId }, { idempotent: true }).then(result => { if (result) saved(); });
    })}>
      <label>{t("Tìm nhân viên")}<input type="search" maxLength={120} value={search} onChange={event => {
        setSearch(event.target.value); setEmployeeId('');
      }}/></label>
      <State query={employees} empty={employees.data?.length === 0}/>
      <label>{t("Nhân viên")}<select value={employeeId} onChange={event => setEmployeeId(event.target.value)} required>
        <option value="">{t("Chọn nhân viên")}</option>{employees.data?.map(item => <option value={item.id} key={item.id}>{employeeName(item)}</option>)}
      </select></label>
      <button type="submit" className="button" disabled={!employeeId || action.pending}>{t("Xác nhận check-in")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function CloseAttendance({ item, close, saved }: { item: Attendance; close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={t('Check-out thủ công · {0}', item.staffName)} close={close} pending={action.pending}>
    <p>{t("Giờ ra sẽ được ghi theo thời điểm xác nhận.")}</p>
    <form onSubmit={event => submit(event, form => {
      void action.send(`/staff-clock/${item.id}/check-out`, { reason: value(form, 'reason') }, { idempotent: true })
        .then(result => { if (result) saved(); });
    })}>
      <label>{t("Lý do")}<input name="reason" maxLength={120} required/></label>
      <button type="submit" className="button" disabled={action.pending}>{t("Xác nhận check-out")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}
