'use client';

import { MoneyInput } from '@/components/money-input';
import { CategoryField, CategorySections } from '@/components/service-categories';
import { DisplayOrderButtons } from '@/components/display-order-buttons';
import { useLanguage } from '@/i18n/language';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { Panel, State } from '@/components/business-ui';
import { useAction, useData } from '@/hooks/use-business';
import { amount, currency, date, submit, value, vietnamDateTimeInput, vietnamLocalTime } from '@/lib/format';
import type { TicketType } from '@/types/tickets';

const windowFields = [
  ['saleStartsAt', 'Mở bán'], ['saleEndsAt', 'Ngừng bán'],
  ['admissionStartsAt', 'Bắt đầu vào cửa'], ['admissionEndsAt', 'Kết thúc vào cửa'],
] as const;

export function TicketTypes() {
  const { t } = useLanguage();
  const query = useData<TicketType[]>('/ticket-types');
  const [editor, setEditor] = useState<TicketType | 'new'>();
  const [notice, setNotice] = useState('');
  return <Panel title={t("Danh sách loại vé")} action={<button type="button" className="button" onClick={() => { setNotice(''); setEditor('new'); }}><Plus size={17}/> {t("Thêm loại vé")}</button>}>
    <State query={query} empty={query.data?.length === 0}/>
    {notice && <p className="success" role="status">{notice}</p>}
    <CategorySections items={query.data} grid="menu-dish-list">{type => <div className="list-row service-list-row" key={type.id}>
      <div><strong>{type.name}</strong><small>{currency.format(type.price)} {t("· Đã bán")} {type.sold}
        {type.capacity != null && `/${type.capacity} vé · Còn ${type.remaining} vé`}</small>
        {type.earlyUntil && type.earlyPrice != null && <small>{t("Giá mua sớm")} {currency.format(type.earlyPrice)} {t("đến")} {date(type.earlyUntil)}</small>}</div>
      <div className="actions">
        <DisplayOrderButtons name={type.name} path={`/service-display-order/ticket-types/${type.id}`}/>
        <button type="button" className="plain" onClick={() => { setNotice(''); setEditor(type); }}>{t("Sửa loại vé")}</button>
      </div>
    </div>}</CategorySections>
    {editor && <TicketTypeEditor type={editor === 'new' ? undefined : editor} close={() => setEditor(undefined)}
      saved={name => { setNotice(`Đã lưu loại vé ${name}.`); setEditor(undefined); }}/>}
  </Panel>;
}

function TicketTypeEditor({ type, close, saved }: { type?: TicketType; close: () => void; saved: (name: string) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={type ? `Sửa ${type.name}` : t("Thêm loại vé")} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, form => {
      const timestamp = (field: string) => {
        const raw = value(form, field);
        return raw ? vietnamDateTimeInput(raw) : null;
      };
      const optionalAmount = (field: string) => value(form, field) ? amount(form, field) : null;
      void action.send<TicketType>(type ? `/ticket-types/${type.id}` : '/ticket-types',
        { name: value(form, 'name'), categoryId: value(form, 'categoryId') || null, price: amount(form, 'price'), active: form.has('active'),
          capacity: optionalAmount('capacity'), earlyPrice: optionalAmount('earlyPrice'), earlyUntil: timestamp('earlyUntil'),
          ...Object.fromEntries(windowFields.map(([field]) => [field, timestamp(field)])) },
        { method: type ? 'PATCH' : 'POST' }).then(result => { if (result) saved(result.name); });
    })}>
      <label>{t("Tên loại vé")}<input name="name" defaultValue={type?.name} maxLength={120} required/></label>
      <CategoryField categoryId={type?.categoryId}/>
      <div className="columns">
        <MoneyInput label={t("Giá vé (đ)")} name="price" min={0} max={1000000000000} defaultValue={type?.price} required/>
        <label>{t("Số vé tối đa")}<input name="capacity" type="number" min={1} max={1000000} placeholder={t("Không giới hạn")} defaultValue={type?.capacity ?? ''}/></label>
      </div>
      <p className="muted">{t("Giờ Việt Nam. Để trống mốc thời gian nếu không giới hạn.")}</p>
      <div className="columns">{windowFields.map(([field, caption]) => <label key={field}>{caption}
        <input name={field} type="datetime-local" defaultValue={type?.[field] ? vietnamLocalTime(type[field]) : ''}/>
      </label>)}</div>
      <div className="columns">
        <MoneyInput label={t("Giá mua sớm (đ)")} name="earlyPrice" min={0} max={1000000000000} defaultValue={type?.earlyPrice ?? ''}/>
        <label>{t("Hết giá mua sớm")}<input name="earlyUntil" type="datetime-local" defaultValue={type?.earlyUntil ? vietnamLocalTime(type.earlyUntil) : ''}/></label>
      </div>
      <label className="check"><input name="active" type="checkbox" defaultChecked={type?.active ?? true}/> {t("Cho phép bán")}</label>
      <button type="submit" className="button" disabled={action.pending}>{t("Lưu loại vé")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

