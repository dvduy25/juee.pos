'use client';

import { useState } from 'react';
import { Plus, Wallet } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { MoneyInput } from '@/components/money-input';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { amount, currency, date, submit, value } from '@/lib/format';
import { useLanguage } from '@/i18n/language';

type Totals = { cashSales: number; cashRefunds: number; cashIn: number; cashOut: number; transfers: number; expectedCash: number };
type Register = { id: string; name: string; shiftId?: string };
type Shift = Partial<Totals> & { id: string; registerId: string; createdAt: string; closedAt?: string; ownShift: boolean;
  openingCash: number; closingCash?: number; cashDifference?: number; openedByName?: string; closedByName?: string;
  confirmedByName?: string; confirmationNote?: string; confirmedAt?: string };

function Difference({ difference }: { difference: number }) {
  const { t } = useLanguage();
  return <span className={`badge${difference ? ' warning' : ''}`}>{difference ?
    t(difference < 0 ? 'Thiếu {0}' : 'Dư {0}', currency.format(Math.abs(difference))) : t('Khớp quỹ')}</span>;
}

export function RegisterShifts() {
  const { t } = useLanguage();
  const { role } = useBusiness();
  const canManage = role === 'OWNER' || role === 'MANAGER';
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<{ kind: 'register' | 'open' } | { kind: 'cash' | 'close' | 'confirm'; shift: Shift }>();
  const action = useAction();
  const registers = useData<Register[]>('/registers', 15000);
  const active = useData<Shift[]>('/shifts?status=OPEN', 15000);
  const history = useData<Shift[]>(`/shifts?status=CLOSED&page=${page}`);
  const freeRegisters = registers.data?.filter(register => !register.shiftId) ?? [];
  const registerName = (id: string) => registers.data?.find(item => item.id === id)?.name ?? t('Quầy thu ngân');

  function open(next: NonNullable<typeof dialog>) {
    action.clearFeedback();
    setDialog(next);
  }

  return <div className="counter-tools-grid">
    <Panel title={t('Ca đang mở')} action={<div className="actions">
      {canManage && <button className="plain" type="button" onClick={() => open({ kind: 'register' })}><Plus size={16}/> {t('Thêm quầy')}</button>}
      <button className="button" type="button" disabled={!freeRegisters.length || active.data?.some(shift => shift.ownShift)}
        onClick={() => open({ kind: 'open' })}><Wallet size={16}/> {t('Mở ca')}</button>
    </div>}>
      <State query={registers}/><State query={active} empty={!active.data?.length}/>
      {!registers.isPending && !freeRegisters.length && !active.data?.length && <p className="muted">{t(registers.data?.length ?
        'Các quầy đang có ca mở.' : canManage ? 'Thêm quầy thu ngân để mở ca đầu tiên.' : 'Hãy nhờ quản lý thêm quầy thu ngân.')}</p>}
      {active.data?.map(shift => <div className="list-row counter-detail-row" key={shift.id}>
        <div><strong>{registerName(shift.registerId)}</strong><small>{shift.openedByName} · {date(shift.createdAt)}</small>
          <small>{t('Tiền đầu ca')} · {currency.format(shift.openingCash)}</small></div>
        <div className="actions"><button type="button" className="plain" onClick={() => open({ kind: 'cash', shift })}>{t('Thu chi')}</button>
          <button type="button" className="button" onClick={() => open({ kind: 'close', shift })}>{t('Chốt ca')}</button></div>
      </div>)}
      {!dialog && action.feedback}
    </Panel>
    <Panel title={t('Lịch sử chốt ca')}>
      <State query={history} empty={!history.data?.length}/>
      {history.data?.map(shift => <div className="list-row counter-detail-row" key={shift.id}>
        <div><strong>{registerName(shift.registerId)}</strong><small>{shift.closedByName ?? shift.openedByName} · {date(shift.closedAt ?? shift.createdAt)}</small>
          {shift.closingCash !== undefined && <small>{t('Tiền thực đếm')} · {currency.format(shift.closingCash)}</small>}
          {shift.confirmedAt && <small>{t('Đã xác nhận bởi {0}', shift.confirmedByName ?? '—')} · {shift.confirmationNote}</small>}</div>
        <div className="actions">{typeof shift.cashDifference === 'number' && <Difference difference={shift.cashDifference}/>}
          {canManage && !!shift.cashDifference && !shift.confirmedAt && <button type="button" className="plain"
            onClick={() => open({ kind: 'confirm', shift })}>{t('Xác nhận chênh lệch')}</button>}</div>
      </div>)}
      {(page > 1 || history.data?.length === 50) && <Pager page={page} full={history.data?.length === 50} onChange={setPage}/>}
    </Panel>
    {dialog && <ShiftDialog dialog={dialog} registers={freeRegisters} action={action} close={() => setDialog(undefined)}/>}
  </div>;
}

function ShiftDialog({ dialog, registers, action, close }: {
  dialog: { kind: 'register' | 'open' } | { kind: 'cash' | 'close' | 'confirm'; shift: Shift };
  registers: Register[]; action: ReturnType<typeof useAction>; close: () => void;
}) {
  const { t } = useLanguage();
  const [counted, setCounted] = useState('');
  const shift = 'shift' in dialog ? dialog.shift : undefined;
  const summary = useData<Totals>(`/shifts/${shift?.id}/summary`, 8000, dialog.kind === 'close');
  const titles = { register: 'Thêm quầy', open: 'Mở ca', cash: 'Thu chi tại quầy', close: 'Chốt ca', confirm: 'Xác nhận chênh lệch' };
  const title = t(titles[dialog.kind]);
  const totals = summary.data;
  function save(form: FormData) {
    const path = `/shifts/${shift?.id}`;
    const run = () => {
      switch (dialog.kind) {
        case 'register': return action.send('/registers', { name: value(form, 'name') });
        case 'open': return action.send('/shifts', { registerId: value(form, 'register'), openingCash: amount(form, 'openingCash') });
        case 'cash': return action.send(`${path}/cash`, { direction: value(form, 'direction'), amount: amount(form, 'amount'), note: value(form, 'note') }, { idempotent: true });
        case 'close': return action.send(`${path}/close`, { closingCash: Number(counted) }, { message: 'Đã chốt ca.' });
        case 'confirm': return action.send(`${path}/confirm`, { note: value(form, 'note') });
      }
    };
    void run().then(result => { if (result) close(); });
  }
  return <BusinessDialog title={title} close={close} pending={action.pending}>
    <form className="counter-form" onSubmit={event => submit(event, save)}>
      {dialog.kind === 'register' && <label>{t('Tên quầy')}<input name="name" defaultValue={t('Quầy thu ngân')} maxLength={120} required/></label>}
      {dialog.kind === 'open' && <><label>{t('Quầy thu ngân')}<select name="register" required>{registers.map(register =>
        <option key={register.id} value={register.id}>{register.name}</option>)}</select></label>
        <MoneyInput label={t('Tiền đầu ca')} name="openingCash" defaultValue={0} required/></>}
      {dialog.kind === 'cash' && <><label>{t('Loại giao dịch')}<select name="direction"><option value="OUT">{t('Chi tiền mặt')}</option>
        <option value="IN">{t('Thu tiền mặt')}</option></select></label><MoneyInput label={t('Số tiền')} name="amount" min={1} required/></>}
      {(dialog.kind === 'cash' || dialog.kind === 'confirm') && <label>{t('Lý do')}<input name="note" maxLength={120} required/></label>}
      {dialog.kind === 'close' && <><State query={summary}/>{totals && shift && <>
        <dl className="shift-figures">
          {([['Tiền đầu ca', shift.openingCash], ['Thu tiền mặt', totals.cashSales], ['Hoàn tiền mặt', -totals.cashRefunds],
            ['Thu khác bằng tiền mặt', totals.cashIn], ['Chi tiền mặt', -totals.cashOut], ['Thu chuyển khoản', totals.transfers],
            ['Tiền mặt theo sổ', totals.expectedCash]] as const).map(([label, number]) =>
            <div key={label}><dt>{t(label)}</dt><dd>{currency.format(number)}</dd></div>)}
        </dl><MoneyInput label={t('Tiền thực đếm')} value={counted} onAmountChange={setCounted} required/>
        {counted !== '' && <div aria-live="polite"><Difference difference={Number(counted) - totals.expectedCash}/></div>}
      </>}</>}
      {action.feedback}<button type="submit" className="button" disabled={action.pending ||
        (dialog.kind === 'close' && (!totals || counted === ''))}>{title}</button>
    </form>
  </BusinessDialog>;
}
