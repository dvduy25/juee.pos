'use client';

import { useId, useState } from 'react';
import { Pager, State } from '@/components/business-ui';
import { useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';

const statusLabels = { UNLISTED: 'Chưa đăng bán', LISTED: 'Đã đăng bán', ARCHIVED: 'Đã ngừng bán' } as const;
const maxSelection = 50;
const quantity = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 });

export type WarehouseListingItem = {
  id: string; name: string; code: string; unit: string; onHand: number; size?: string;
  listingStatus: keyof typeof statusLabels;
};

export function WarehouseListingPicker({ selected, select, next, hidden }: {
  selected: WarehouseListingItem[]; select: (items: WarehouseListingItem[]) => void; next: () => void; hidden: boolean;
}) {
  const { t } = useLanguage();
  const statusId = useId();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const query = useData<{ items: WarehouseListingItem[]; hasMore: boolean }>(
    `/retail-products/warehouse?page=${page}&q=${encodeURIComponent(q)}${status ? `&status=${status}` : ''}`, undefined, !hidden);
  const items = query.data?.items ?? [];
  const checkedIds = new Set(selected.map(item => item.id));
  const selectable = items.filter(item => item.listingStatus === 'UNLISTED' && !checkedIds.has(item.id));
  const remaining = maxSelection - selected.length;
  const hasUnavailable = items.some(item => checkedIds.has(item.id) && item.listingStatus !== 'UNLISTED');

  return <div hidden={hidden}>
    <div className="menu-list-filters">
      <label>{t("Tìm trong kho")}<input type="search" value={q} placeholder={t("Tên, mã hàng hoặc mã vạch")} maxLength={120}
        onChange={event => { setQ(event.currentTarget.value); setPage(1); }}/></label>
      <label>{t("Trạng thái đăng bán")}<select value={status} onChange={event => { setStatus(event.currentTarget.value); setPage(1); }}>
        <option value="">{t("Tất cả trạng thái")}</option>
        {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
      </select></label>
    </div>
    <State query={query} empty={query.data?.items.length === 0}/>
    {items.length > 0 && <div className="retail-listing-items">
      {selectable.length > 0 && <button className="plain retail-select-page" type="button" disabled={remaining === 0}
        onClick={() => select([...selected, ...selectable.slice(0, remaining)])}>{t("Chọn hàng chưa đăng trên trang này")}</button>}
      {items.map(item => {
        const checked = checkedIds.has(item.id);
        const unlisted = item.listingStatus === 'UNLISTED';
        return <label key={item.id} className="retail-listing-row" data-selected={checked}>
          <input type="checkbox" checked={checked} disabled={!checked && (!unlisted || remaining === 0)} aria-label={`${item.name} · ${item.code}`}
            aria-describedby={`${statusId}-${item.id}`}
            onChange={() => select(checked ? selected.filter(row => row.id !== item.id) : [...selected, item])}/>
          <span className="retail-listing-name"><strong>{item.name}</strong>
            <small>{item.code} · {t("Tồn {0} {1}", quantity.format(item.onHand / 1000), item.unit)}</small></span>
          <span id={`${statusId}-${item.id}`} className={`badge${unlisted ? ' retail-unlisted' : item.listingStatus === 'ARCHIVED' ? ' warning' : ''}`}>
            {t(statusLabels[item.listingStatus])}
          </span>
        </label>;
      })}
    </div>}
    {(page > 1 || query.data?.hasMore) && <Pager page={page} full={!!query.data?.hasMore} onChange={setPage}/>}
    {hasUnavailable && <p className="error" role="alert">{t("Hãy bỏ chọn các mặt hàng đã đăng hoặc đã ngừng bán.")}</p>}
    {status === 'ARCHIVED' && items.length > 0 && <p className="muted">{t("Dùng nút Bán lại trong danh sách Sản phẩm bán lẻ để mở bán lại.")}</p>}
    <div className="retail-listing-footer">
      <strong role="status">{t("Đã chọn {0}/{1} mặt hàng", selected.length, maxSelection)}</strong>
      <div className="actions">
        {!!selected.length && <button type="button" className="plain" onClick={() => select([])}>{t("Bỏ chọn tất cả")}</button>}
        <button type="button" className="button" disabled={!selected.length || hasUnavailable} onClick={next}>{t("Tiếp tục nhập giá")}</button>
      </div>
    </div>
  </div>;
}
