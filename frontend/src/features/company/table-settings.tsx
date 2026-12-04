'use client';

import { MoneyInput } from '@/components/money-input';
import { CategoryField, CategorySections } from '@/components/service-categories';
import { DisplayOrderButtons } from '@/components/display-order-buttons';
import { useLanguage } from '@/i18n/language';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useData } from '@/hooks/use-business';
import { amount, currency, submit, value } from '@/lib/format';
import { tableState, type BuffetPackage, type BuffetRates, type DiningTable, type TableResponse } from '@/types/business';
import type { Product } from '@/types/catalog';
import { TableDiscounts } from '@/features/dashboard/sales';

export function TableSettings() {
  const { t } = useLanguage();
  const query = useData<TableResponse>('/tables');
  const action = useAction();
  const [editor, setEditor] = useState<DiningTable | 'table' | 'area'>();
  const [removing, setRemoving] = useState<DiningTable>();
  const areas = query.data?.areas ?? [];
  const editing = typeof editor === 'object' ? editor : undefined;
  function openEditor(next: DiningTable | 'table' | 'area') {
    action.clearFeedback();
    setRemoving(undefined);
    setEditor(next);
  }
  return <><Panel title={t("Bàn và khu vực")} action={query.isSuccess && <div className="actions business-filters">
    <button type="button" className="plain" aria-haspopup="dialog" disabled={action.pending} onClick={() => openEditor('area')}>{t("Thêm khu vực")}</button>
    <button type="button" className="button" aria-haspopup="dialog" disabled={action.pending} onClick={() => openEditor('table')}>
      <Plus size={17} aria-hidden="true"/> {t("Thêm bàn")}</button>
  </div>}>
    <State query={query} empty={query.data?.tables.length === 0}/>
    {query.data?.tables.map(table => <div className="list-row" key={table.id}>
      <div><strong>{table.name}</strong><small>{areas.find(area => area.id === table.areaId)?.name ?? 'Khu vực chung'} · {t(tableState(table).label)}</small></div>
      <div className="actions"><button type="button" className="plain" aria-haspopup="dialog" disabled={action.pending || !!table.sessionId}
        onClick={() => openEditor(table)}>{t("Sửa")}</button>
        <button type="button" className="plain" disabled={action.pending || !!table.sessionId || table.reserved} onClick={() => setRemoving(table)}>{t("Xóa")}</button></div>
    </div>)}
    {removing && <div className="notice"><p>{t("Xóa bàn")} <strong>{removing.name}</strong> {t("và hủy mã QR của bàn này?")}</p>
      <div className="actions"><button className="button" disabled={action.pending} onClick={() => void action.send(`/tables/${removing.id}`, undefined,
        { method: 'DELETE', message: 'Đã xóa bàn.' }).then(result => { if (result) setRemoving(undefined); })}>{t("Xác nhận xóa")}</button>
        <button className="plain" disabled={action.pending} onClick={() => setRemoving(undefined)}>{t("Quay lại")}</button></div></div>}
    {!editor && action.feedback}
  </Panel>
  {editor === 'area' ? <BusinessDialog title={t("Thêm khu vực")} close={() => setEditor(undefined)} pending={action.pending} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => void action.send('/table-areas', { name: value(form, 'name') },
      { message: 'Đã thêm khu vực.' }).then(result => { if (result) setEditor(undefined); }))}>
      <label>{t("Tên khu vực")}<input name="name" required maxLength={120}/></label>
      <button className="button" disabled={action.pending}>{t("Thêm khu vực")}</button>
    </form>{action.feedback}
  </BusinessDialog> : editor && <BusinessDialog title={editing ? t("Sửa bàn") : t("Thêm bàn")}
    close={() => setEditor(undefined)} pending={action.pending} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => {
      const areaId = value(form, 'area');
      void action.send(editing ? `/tables/${editing.id}` : '/tables', { name: value(form, 'name'), areaId: areaId || (editing ? null : undefined) },
        { method: editing ? 'PATCH' : 'POST', message: editing ? 'Đã lưu thông tin bàn.' : 'Đã thêm bàn.' })
        .then(result => { if (result) setEditor(undefined); });
    })}>
      <label>{t("Tên bàn")}<input name="name" required maxLength={120} defaultValue={editing?.name}/></label>
      <label>{t("Khu vực")}<select name="area" defaultValue={editing?.areaId ?? ''}><option value="">{t("Khu vực chung")}</option>
        {areas.map(area => <option key={area.id} value={area.id}>{area.name}</option>)}</select></label>
      <button className="button" disabled={action.pending}>{editing ? t("Lưu bàn") : t("Thêm bàn")}</button>
    </form>{action.feedback}
  </BusinessDialog>}
  {query.isSuccess && <TableDiscounts/>}</>;
}

type PackageProduct = Pick<Product, 'id' | 'name' | 'status' | 'productType'>;

export function BuffetSettings() {
  const { t } = useLanguage();
  const query = useData<{ packages: BuffetPackage[]; products: PackageProduct[]; previousRates?: BuffetRates }>('/buffet-packages');
  const [editor, setEditor] = useState<BuffetPackage | 'new'>();
  const action = useAction();
  const editing = editor === 'new' ? undefined : editor;
  return <><Panel title={t("Gói buffet tại chi nhánh")} action={query.isSuccess &&
    <button type="button" className="button" aria-haspopup="dialog" disabled={action.pending} onClick={() => { action.clearFeedback(); setEditor('new'); }}>
      <Plus size={17} aria-hidden="true"/> {t("Tạo gói buffet")}</button>}>
    <State query={query} empty={query.data?.packages.length === 0}/>
    <CategorySections items={query.data?.packages} grid="menu-dish-list">{pack => <div className="list-row service-list-row" key={pack.id}>
      <div><strong>{pack.name}</strong><small>{currency.format(pack.adultPrice)} {t("người lớn ·")} {currency.format(pack.childPrice)} {t("trẻ em")}</small>
        <small>{pack.productIds.length} {t("món ·")} {pack.enabled ? t("Đang dùng") : t("Ngừng dùng")}</small></div>
      <div className="actions">
        <DisplayOrderButtons name={pack.name} path={`/service-display-order/buffet-packages/${pack.id}`}/>
        <button className="plain" type="button" aria-haspopup="dialog" disabled={action.pending} onClick={() => { action.clearFeedback(); setEditor(pack); }}>{t("Sửa gói")}</button>
      </div>
    </div>}</CategorySections>
    {!editor && action.feedback}
  </Panel>{editor && query.data && <BusinessDialog title={editing ? `Sửa ${editing.name}` : t("Tạo gói buffet")}
    close={() => setEditor(undefined)} pending={action.pending} closeLabel="Hủy">
    <BuffetPackageForm pack={editing} previousRates={query.data.packages.length ? undefined : query.data.previousRates}
      known={query.data.products} pending={action.pending} save={input => {
      void action.send(editing ? `/buffet-packages/${editing.id}` : '/buffet-packages', input,
        { method: editing ? 'PATCH' : 'POST', message: 'Đã lưu gói buffet.' }).then(result => {
        if (result) setEditor(undefined);
      });
    }}/>
    {action.feedback}
  </BusinessDialog>}</>;
}

function BuffetPackageForm({ pack, known, pending, save, previousRates }: {
  pack?: BuffetPackage; known: PackageProduct[]; pending: boolean; save: (input: Omit<BuffetPackage, 'id'>) => void; previousRates?: BuffetRates;
}) {
  const { t } = useLanguage();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const menu = useData<PackageProduct[]>(`/products?productType=FOOD&page=${page}&q=${encodeURIComponent(q)}`);
  const [selected, setSelected] = useState(() => new Map(pack?.productIds.map(id => [id, known.find(item => item.id === id)?.name ?? 'Món đã ngừng bán'])));
  function toggle(item: PackageProduct, checked: boolean) {
    setSelected(previous => {
      const next = new Map(previous);
      if (checked) next.set(item.id, item.name);
      else next.delete(item.id);
      return next;
    });
  }
  return <form onSubmit={event => submit(event, form => save({ name: value(form, 'name'), adultPrice: amount(form, 'adultPrice'),
    categoryId: value(form, 'categoryId') || null, childPrice: amount(form, 'childPrice'), productIds: [...selected.keys()], enabled: form.has('enabled') }))}>
    <label>{t("Tên gói")}<input name="name" defaultValue={pack?.name} maxLength={120} required/></label>
    <CategoryField categoryId={pack?.categoryId}/>
    <div className="form-grid form-grid-business">
      <MoneyInput label={t("Người lớn (đ/khách)")} name="adultPrice" min={1} max={1000000000000} defaultValue={pack?.adultPrice ?? previousRates?.adultPrice} required/>
      <MoneyInput label={t("Trẻ em (đ/khách)")} name="childPrice" min={0} max={1000000000000} defaultValue={pack?.childPrice ?? previousRates?.childPrice ?? 0} required/>
    </div>
    <label className="check"><input name="enabled" type="checkbox" defaultChecked={pack?.enabled ?? true}/> {t("Cho phép chọn khi mở bàn")}</label>
    <fieldset><legend>{t("Món trong gói ·")} {selected.size} {t("đã chọn")}</legend>
      {!!selected.size && <details className="business-details"><summary>{t("Xem món đã chọn")}</summary><div className="table-ordered-items">
        {[...selected].map(([id, name]) => <div className="list-row" key={id}><span>{name}</span>
          <button className="plain" type="button" onClick={() => setSelected(previous => new Map([...previous].filter(([itemId]) => itemId !== id)))}>{t("Bỏ món")}</button></div>)}
      </div></details>}
      <label>{t("Tìm món")}<input value={q} maxLength={100} onChange={event => { setQ(event.target.value); setPage(1); }}/></label>
      <State query={menu} empty={menu.data?.length === 0}/>
      <div className="table-ordered-items">{menu.data?.map(item => <label className="check" key={item.id}>
        <input type="checkbox" checked={selected.has(item.id)} disabled={!selected.has(item.id) && selected.size >= 500}
          onChange={event => toggle(item, event.target.checked)}/>{item.name}
      </label>)}</div>
      {(page > 1 || menu.data?.length === 50) && <Pager page={page} full={menu.data?.length === 50} onChange={setPage}/>}
    </fieldset>
    <button className="button" disabled={pending || selected.size === 0}>{t("Lưu gói buffet")}</button>
  </form>;
}
