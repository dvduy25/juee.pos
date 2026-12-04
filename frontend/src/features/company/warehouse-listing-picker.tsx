'use client';

import { useId, useState } from 'react';
import { Pager, State } from '@/components/business-ui';
import { useBusiness, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';

const statusLabels = { UNLISTED: 'Chưa đăng bán', LISTED: 'Đã đăng bán', ARCHIVED: 'Đã ngừng bán' } as const;
const quantity = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 });

export type WarehouseListingItem = {
  id: string; name: string; code: string; unit: string; onHand: number; size?: string;
  listingStatus: keyof typeof statusLabels;
};

export function WarehouseListingPicker({ selected, select, next, hidden }: {
  selected: WarehouseListingItem[]; select: (items: WarehouseListingItem[]) => void; next: () => void; hidden: boolean;
}) {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const statusId = useId();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [selectingAll, setSelectingAll] = useState(false);
  const [selectError, setSelectError] = useState('');
  const query = useData<{ items: WarehouseListingItem[]; hasMore: boolean }>(
    `/retail-products/warehouse?page=${page}&q=${encodeURIComponent(q)}${status ? `&status=${status}` : ''}`, undefined, !hidden);
  const items = query.data?.items ?? [];
  const checkedIds = new Set(selected.map(item => item.id));
  const selectable = items.filter(item => item.listingStatus === 'UNLISTED' && !checkedIds.has(item.id));
  const hasUnavailable = items.some(item => checkedIds.has(item.id) && item.listingStatus !== 'UNLISTED');

  async function selectAll() {
    if (selectingAll) return;
    setSelectingAll(true);
    setSelectError('');
    try {
      select(await api<WarehouseListingItem[]>(`${root}/retail-products/warehouse/unlisted`));
      setQ('');
      setStatus('UNLISTED');
      setPage(1);
      if (!q && status === 'UNLISTED' && page === 1) await query.refetch();
    } catch (cause) {
      setSelectError(cause instanceof Error ? cause.message : 'Không tải được danh sách hàng chưa đăng bán.');
    } finally {
      setSelectingAll(false);
    }
  }

  return <div hidden={hidden}>
    <div className="menu-list-filters">
      <label>{t("Tìm trong kho")}<input type="search" value={q} placeholder={t("Tên, mã hàng hoặc mã vạch")} maxLength={120} disabled={selectingAll}
        onChange={event => { setQ(event.currentTarget.value); setPage(1); }}/></label>
      <label>{t("Trạng thái đăng bán")}<select value={status} disabled={selectingAll} onChange={event => { setStatus(event.currentTarget.value); setPage(1); }}>
        <option value="">{t("Tất cả trạng thái")}</option>
        {Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
      </select></label>
    </div>
    <div className="retail-listing-tools">
      <button className="plain" type="button" disabled={selectingAll} onClick={() => void selectAll()}>
        {selectingAll ? t("Đang chọn hàng chưa đăng…") : t("Chọn tất cả hàng chưa đăng")}
      </button>
      {selectable.length > 0 && <button className="plain" type="button" disabled={selectingAll}
        onClick={() => select([...selected, ...selectable])}>{t("Chọn hàng chưa đăng trên trang này")}</button>}
    </div>
    {selectError && <p className="error" role="alert">{t(selectError)}</p>}
    <State query={query} empty={query.data?.items.length === 0}/>
    {items.length > 0 && <div className="retail-listing-items">
      {items.map(item => {
        const checked = checkedIds.has(item.id);
        const unlisted = item.listingStatus === 'UNLISTED';
        return <label key={item.id} className="retail-listing-row" data-selected={checked}>
          <input type="checkbox" checked={checked} disabled={selectingAll || (!checked && !unlisted)} aria-label={`${item.name} · ${item.code}`}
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
      <strong role="status">{t("Đã chọn {0} mặt hàng", selected.length)}</strong>
      <div className="actions">
        {!!selected.length && <button type="button" className="plain" disabled={selectingAll} onClick={() => select([])}>{t("Bỏ chọn tất cả")}</button>}
        <button type="button" className="button" disabled={selectingAll || !selected.length || hasUnavailable} onClick={next}>{t("Tiếp tục nhập giá")}</button>
      </div>
    </div>
  </div>;
}
