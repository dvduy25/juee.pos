'use client';

import { useLanguage } from '@/i18n/language';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { submit, value } from '@/lib/format';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useData } from '@/hooks/use-business';

export function Customers() {
  const { t } = useLanguage();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const query = useData<{ id: string; name: string; phone: string }[]>(`/customers?page=${page}&q=${encodeURIComponent(q)}`);
  const action = useAction();
  return <><Panel title={t("Danh sách khách hàng")} action={<button type="button" className="button" aria-haspopup="dialog"
    disabled={action.pending} onClick={() => { action.clearFeedback(); setCreating(true); }}><Plus size={17} aria-hidden="true"/> {t("Thêm khách hàng")}</button>}>
    <label>{t("Tìm kiếm")}<input value={q} maxLength={80} onChange={event => {
    setQ(event.target.value); setPage(1);
  }}/></label><State query={query} empty={query.data?.length === 0}/>
    {query.data?.map(item => <div className="list-row" key={item.id}><strong>{item.name}</strong><span>{item.phone}</span></div>)}
    <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>
    {!creating && action.feedback}
  </Panel>{creating && <BusinessDialog title={t("Thêm khách hàng")} close={() => setCreating(false)} pending={action.pending} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => void action.send('/customers',
      { name: value(form, 'name'), phone: value(form, 'phone') }).then(result => { if (result) setCreating(false); }))}>
      <label>{t("Họ tên")}<input name="name" required maxLength={120}/></label>
      <label>{t("Số điện thoại")}<input name="phone" type="tel" required maxLength={16}/></label>
      <button className="button" disabled={action.pending}>{t("Lưu khách hàng")}</button>
    </form>{action.feedback}
  </BusinessDialog>}</>;
}
