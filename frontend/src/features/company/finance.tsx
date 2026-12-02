'use client';

import { MoneyInput } from '@/components/money-input';
import { useLanguage } from '@/i18n/language';
import { useState } from 'react';
import { Download, Plus, X } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, Panel, State } from '@/components/business-ui';
import { CsvExport, ReportPeriodFields, reportParams, type ReportPeriod } from '@/components/report-period';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { amount, currency, date, submit, value, vietnamDateTimeInput, vietnamLocalTime } from '@/lib/format';
import { downloadCsv, downloadFile } from '@/lib/csv';
import { BillDetail } from '@/features/dashboard/sales';
import { ServicePaymentField, paymentMethodLabels, type PaymentMethod } from '@/features/dashboard/service-payment';
import { apiBlob } from '@/services/api-client';
import type { Product } from '@/types/catalog';
import type { OperatingExpenses } from '@/types/finance';
import { usesMemberships, usesRetail, usesTables } from '@/types/business';
import { PayrollReceipt } from './payroll';
import { WarehouseCatalog, WarehousePicker } from './warehouse';

type Totals = { count: number; total: number; tax: number };
type AccountingRow = Pick<Totals, 'count' | 'total'> & { label: string; tax?: number };
type Receipt = { id: string; supplier: string; reference?: string; createdAt: string; method: PaymentMethod; totalAmount: number;
  subtotal: number; taxAmount: number; lines: { itemId: string; name: string; unit: string; quantity: number; unitCost: number; subtotal: number; taxAmount: number;
    expiresOn?: string | null }[] };
type Promotion = { id: string; name: string; code: string; kind: 'PERCENT' | 'FIXED'; value: number; minimum: number;
  startsAt: string; endsAt: string; enabled: boolean; productIds?: string[] };
type JournalEntry = { id: string; occurredAt: string; direction: 'IN' | 'OUT'; method?: PaymentMethod; amount: number;
  note: string; source: string; category?: string; billId?: string; payrollPaymentId?: string; payrollMembershipId?: string };
type Ledger = { opening: number; income: number; expenses: number; closing: number; items: JournalEntry[] };

const journalLabels: Record<string, string> = {
  MANUAL: 'Ghi thủ công', SALE: 'Thu hóa đơn', HOTEL: 'Thu tiền phòng',
  TICKET: 'Thu bán vé', TICKET_REFUND: 'Hoàn vé', MEMBER: 'Thu phí hội viên', PURCHASE: 'Chi nhập hàng', REFUND: 'Hoàn tiền', PAYROLL: 'Chi trả lương',
};
const expenseLabels = { STAFF: 'Tiền nhân viên', RENT: 'Tiền mặt bằng', UTILITIES: 'Điện nước', OTHER: 'Chi phí khác' };

function TaxField({ initial = 0, label = 'Thuế (%)' }: { initial?: number; label?: string }) {
  const { t } = useLanguage();
  return <label>{t(label)}<input name="tax" type="number" min={0} max={100} step={0.01} defaultValue={initial / 100} required/></label>;
}

function PurchaseLine({ trackExpiry, ingredient, remove }: { trackExpiry: boolean; ingredient: boolean; remove?: () => void }) {
  const { t } = useLanguage();
  const [cost, setCost] = useState('');
  const [itemId, setItemId] = useState('');
  return <fieldset>
    <legend>{ingredient ? t("Nguyên liệu nhập") : t("Mặt hàng nhập")}</legend>
    <WarehousePicker ingredient={ingredient} onSelect={item => { setItemId(item.id); setCost(item.unitCost === undefined ? '' : String(item.unitCost)); }}/>
    <div className="form-grid form-grid-business">
      <label>{t("Số lượng")}<input name="quantity" type="number" min="0.001" max="999999999.999" step="0.001" defaultValue="1" required/></label>
      <label>{t("Giá nhập trước thuế (đ/đơn vị)")}<MoneyInput name="unitCost" min="0" max="1000000000000"
        required value={cost} onAmountChange={setCost}/></label>
      <TaxField/>
      {trackExpiry && <label>{t("Hạn sử dụng")}<input key={itemId} name="expiresOn" type="date" max="9999-12-31"/></label>}
    </div>
    {remove && <button className="plain" type="button" onClick={remove}><X size={15}/> {t("Bỏ dòng")}</button>}
  </fieldset>;
}

function PurchaseForm({ close, trackExpiry, ingredient }: { close: () => void; trackExpiry: boolean; ingredient: boolean }) {
  const { t } = useLanguage();
  const [lines, setLines] = useState([0]);
  const [number, setNumber] = useState(1);
  const action = useAction();
  return <BusinessDialog title={t("Lập phiếu nhập hàng")} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, form => {
      const quantities = form.getAll('quantity');
      const costs = form.getAll('unitCost');
      const rates = form.getAll('tax');
      const expiryDates = form.getAll('expiresOn');
      void action.send('/purchases', {
        supplier: value(form, 'supplier'), reference: value(form, 'reference') || undefined, method: value(form, 'paymentMethod'),
        lines: form.getAll('warehouseItemId').map((itemId, index) => ({ itemId, quantity: String(quantities[index]),
          unitCost: Number(costs[index]), taxBps: Math.round(Number(rates[index]) * 100), expiresOn: expiryDates[index] || undefined })),
      }, { idempotent: true }).then(result => { if (result) close(); });
    })}>
      <div className="columns"><label>{t("Nhà cung cấp")}<input name="supplier" maxLength={120} required/></label>
        <label>{t("Số chứng từ")}<input name="reference" maxLength={120}/></label></div>
      <ServicePaymentField neutral/>
      {lines.map(line => <PurchaseLine key={line} trackExpiry={trackExpiry} ingredient={ingredient}
        remove={lines.length > 1 ? () => setLines(lines.filter(id => id !== line)) : undefined}/>)}
      <div className="actions business-filters">
        <button type="button" className="plain" disabled={lines.length >= 30} onClick={() => {
          setLines([...lines, number]); setNumber(number + 1);
        }}><Plus size={16}/> {ingredient ? t("Thêm dòng nguyên liệu") : t("Thêm mặt hàng")}</button>
        <button className="button" disabled={action.pending}>{t("Ghi nhận nhập hàng và chi tiền")}</button>
      </div>
    </form>{action.feedback}
  </BusinessDialog>;
}

function PurchaseReceiptLines({ receipt }: { receipt: Receipt }) {
  const { t } = useLanguage();
  return <>
    <p className="muted">{date(receipt.createdAt)} · {t(paymentMethodLabels[receipt.method])}{receipt.reference && ` · ${receipt.reference}`}</p>
    {receipt.lines.map(line => <div className="list-row" key={`${line.itemId}:${line.expiresOn ?? ''}`}><div>{line.name}<small>{line.quantity / 1000} {line.unit}</small>
      {line.expiresOn && <small>HSD {line.expiresOn.split('-').reverse().join('/')}</small>}</div>
      <div><strong>{currency.format(line.subtotal + line.taxAmount)}</strong><small>{currency.format(line.unitCost)}/{line.unit}</small>
        <small>{t("Thuế")} {currency.format(line.taxAmount)}</small></div></div>)}
    <div className="list-row">{t("Trước thuế")} <strong>{currency.format(receipt.subtotal)}</strong></div>
    <div className="list-row">{t("Thuế nhập")} <strong>{currency.format(receipt.taxAmount)}</strong></div>
    <div className="list-row">{t("Tổng chi")} <strong>{currency.format(receipt.totalAmount)}</strong></div>
  </>;
}

function PurchaseExpenseDetail({ id }: { id: string }) {
  const receipt = useData<Receipt>(`/purchases/${id}`);
  return <><State query={receipt}/>{receipt.data && <PurchaseReceiptLines receipt={receipt.data}/>}</>;
}

export function Purchases() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [catalog, setCatalog] = useState(false);
  const inventory = usesRetail(branch.mode) || usesTables(branch.mode);
  const ingredient = usesTables(branch.mode) && branch.mode !== 'HYBRID';
  const query = useData<Receipt[]>(`/purchases?page=${page}`, undefined, !catalog);
  if (catalog) return <>
    <button type="button" className="plain" onClick={() => setCatalog(false)}>{t("Về phiếu nhập hàng")}</button>
    <WarehouseCatalog/>
  </>;
  return <Panel title={t("Phiếu nhập hàng")} action={<div className="actions business-filters">
    {inventory && <button type="button" className="plain" onClick={() => setCatalog(true)}>{ingredient ? t("Danh mục nguyên liệu") : t("Danh mục hàng kho")}</button>}
    <CsvExport path="/purchases/export" filename="juee-nhap-hang" label={t("Xuất nhập hàng CSV")}/>
    <button type="button" className="button" onClick={() => setCreating(true)}><Plus size={17}/> {t("Lập phiếu nhập")}</button>
  </div>}>
    <State query={query} empty={query.data?.length === 0}/>
    {query.data?.map(item => <details className="business-details" key={item.id}><summary>
      <strong>{item.supplier}</strong> · {currency.format(item.totalAmount)}
    </summary>
      <PurchaseReceiptLines receipt={item}/>
    </details>)}
    <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>
    {creating && <PurchaseForm trackExpiry={inventory} ingredient={ingredient} close={() => { setCreating(false); setPage(1); }}/>}
  </Panel>;
}

export function Promotions() {
  const { t } = useLanguage();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const query = useData<Promotion[]>(`/retail-promotions?page=${page}`);
  const action = useAction();
  return <><Panel title={t("Khuyến mãi bán lẻ")} action={<button type="button" className="button" aria-haspopup="dialog" onClick={() => setCreating(true)}>
    <Plus size={17} aria-hidden="true"/> {t("Tạo khuyến mãi")}</button>}>
    {notice && <p className="success" role="status">{t(notice)}</p>}
    <State query={query} empty={query.data?.length === 0}/>
    {query.data?.map(item => <div className="list-row service-list-row" key={item.id}>
      <div><strong>{item.name}</strong>
        <small>{t("Mã giảm giá cho khách")} <code>{item.code}</code></small>
        <small>{item.kind === 'PERCENT' ? t("Giảm {0}%", item.value) : t("Giảm {0}", currency.format(item.value))} {t("· Đơn từ")} {currency.format(item.minimum)}</small>
        <small>{item.productIds ? t("Áp dụng cho {0} sản phẩm", item.productIds.length) : t("Áp dụng toàn đơn")}</small>
        <small>{date(item.startsAt)} → {date(item.endsAt)}</small>
      </div>
      <button type="button" className="plain" disabled={action.pending} onClick={() => void action.send(`/retail-promotions/${item.id}`,
        { enabled: !item.enabled }, { method: 'PATCH' })}>{item.enabled ? t("Tắt") : t("Bật")}</button>
    </div>)}
    <Pager page={page} full={query.data?.length === 50} onChange={setPage}/>{action.feedback}
  </Panel>{creating && <PromotionEditor close={() => setCreating(false)} saved={() => { setCreating(false); setPage(1); setNotice('Đã lưu.'); }}/>}</>;
}

function PromotionEditor({ close, saved }: { close: () => void; saved: () => void }) {
  const { t } = useLanguage();
  const [kind, setKind] = useState('PERCENT');
  const [targeted, setTargeted] = useState(false);
  const [search, setSearch] = useState('');
  const [productPage, setProductPage] = useState(1);
  const [selected, setSelected] = useState(new Map<string, string>());
  const products = useData<Pick<Product, 'id' | 'name' | 'variants'>[]>(`/products?productType=RETAIL&page=${productPage}&q=${encodeURIComponent(search)}`, undefined, targeted);
  const action = useAction();

  function selectProduct(id: string, name?: string) {
    setSelected(previous => {
      const next = new Map(previous);
      if (name === undefined) next.delete(id);
      else next.set(id, name);
      return next;
    });
  }

  return <BusinessDialog title={t("Tạo khuyến mãi")} close={close} pending={action.pending} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => {
      if (targeted && !selected.size) return;
      const startsAt = new Date(`${value(form, 'from')}+07:00`);
      const endsAt = new Date(`${value(form, 'to')}+07:00`);
      if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) return;
      void action.send('/retail-promotions', { name: value(form, 'name'), code: value(form, 'code'), kind,
        value: amount(form, 'value'), minimum: amount(form, 'minimum'), startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), enabled: true,
        ...(targeted ? { productIds: [...selected.keys()] } : {}) }).then(result => { if (result) saved(); });
    })}>
      <label>{t("Tên chương trình")}<input name="name" maxLength={120} required/></label>
      <label>{t("Mã giảm giá cho khách")}<input name="code" maxLength={30} placeholder="KHACHQUEN10" autoCapitalize="characters" autoComplete="off" required/></label>
      <div className="columns"><label>{t("Loại giảm")}<select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="PERCENT">{t("Phần trăm")}</option><option value="FIXED">{t("Tiền cố định")}</option>
      </select></label><label>{t("Mức giảm (")}{kind === 'PERCENT' ? '%' : 'đ'}){kind === 'PERCENT' ?
        <input key={kind} name="value" type="number" min={1} max={100} step={1} required/> :
        <MoneyInput key={kind} name="value" min={1} max={1000000000000} required/>}</label></div>
      <label>{t("Phạm vi áp dụng")}<select value={targeted ? 'PRODUCTS' : 'ORDER'} onChange={event => setTargeted(event.target.value === 'PRODUCTS')}>
        <option value="ORDER">{t("Toàn đơn")}</option><option value="PRODUCTS">{t("Sản phẩm được chọn")}</option>
      </select></label>
      {targeted && <fieldset><legend>{t("Sản phẩm áp dụng ·")} {selected.size} {t("đã chọn")}</legend>
        {selected.size > 0 && <details className="business-details"><summary>{t("Xem sản phẩm đã chọn")}</summary><div className="promotion-product-list">
          {[...selected].map(([id, name]) => <div className="list-row" key={id}><span>{name}</span>
            <button type="button" className="plain" onClick={() => selectProduct(id)}>{t("Bỏ")}</button></div>)}
        </div></details>}
        <label>{t("Tìm sản phẩm")}<input type="search" value={search} maxLength={100} onChange={event => { setSearch(event.target.value); setProductPage(1); }}/></label>
        <State query={products} empty={products.data?.length === 0}/>
        <div className="promotion-product-list">{products.data?.map(item => {
          const sku = item.variants[0]?.sku;
          const name = sku ? `${item.name} · ${sku}` : item.name;
          return <label className="check" key={item.id}>
            <input type="checkbox" checked={selected.has(item.id)} disabled={!selected.has(item.id) && selected.size >= 500}
              onChange={event => selectProduct(item.id, event.target.checked ? name : undefined)}/>{name}
          </label>;
        })}</div>
        {(productPage > 1 || products.data?.length === 50) && <Pager page={productPage} full={products.data?.length === 50} onChange={setProductPage}/>}
      </fieldset>}
      <label>{t("Đơn tối thiểu (đ)")}<MoneyInput name="minimum" min={0} max={1000000000000} defaultValue={0} required/></label>
      <label>{t("Bắt đầu (giờ Việt Nam)")}<input name="from" type="datetime-local" required/></label>
      <label>{t("Kết thúc (giờ Việt Nam)")}<input name="to" type="datetime-local" required/></label>
      <button className="button" disabled={action.pending || (targeted && !selected.size)}>{t("Tạo khuyến mãi")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

export function Accounting() {
  const { t } = useLanguage();
  const [period, setPeriod] = useState<ReportPeriod>('month');
  const [on, setOn] = useState('');
  const [editingTax, setEditingTax] = useState(false);
  const { branch } = useBusiness();
  const retail = usesRetail(branch.mode);
  const membership = usesMemberships(branch.mode);
  type ServiceTotals = Pick<Totals, 'count' | 'total'>;
  const query = useData<{ sales: Totals; purchases: Totals; memberPayments: ServiceTotals;
    hotelPayments: ServiceTotals; ticketPayments: ServiceTotals; ticketRefunds: ServiceTotals; payrollPayments: ServiceTotals;
    operatingExpenses: OperatingExpenses; taxBps: number }>(
    `/accounting?${reportParams(period, on)}`);
  const profitQuery = useData<{ profitBeforeTax: number; adjustedProfit: { amount: number; provisional: boolean };
    cash: { operatingExpenses: OperatingExpenses } }>(`/reports?${reportParams(period, on)}&view=company`);
  const action = useAction();
  const report = query.data;
  const profit = profitQuery.data;
  const profitLabel = profit?.adjustedProfit.provisional ? 'Lợi nhuận trước thuế (tạm tính)' : 'Lợi nhuận trước thuế';
  const showMemberPayments = !!report && (membership || report.memberPayments.count > 0);
  const rows: AccountingRow[] = report ? [
    { label: 'Hóa đơn POS chưa hủy', ...report.sales },
    ...(showMemberPayments ? [{ label: 'Phiếu thu gói hội viên', ...report.memberPayments }] : []),
    ...(branch.mode === 'HOTEL' || report.hotelPayments.count ? [{ label: 'Phiếu thu tiền phòng', ...report.hotelPayments }] : []),
    ...(branch.mode === 'TICKETS' || report.ticketPayments.count ? [{ label: 'Phiếu thu bán vé', ...report.ticketPayments }] : []),
    ...(branch.mode === 'TICKETS' || report.ticketRefunds.count ? [{ label: 'Phiếu chi hoàn vé', ...report.ticketRefunds }] : []),
    { label: 'Phiếu nhập hàng', ...report.purchases },
    ...report.operatingExpenses.items.flatMap(item => {
      if (item.kind !== 'STAFF' || !report.payrollPayments?.count) return [item];
      const payroll = report.payrollPayments;
      const otherStaff = { label: 'Chi phí nhân viên khác', count: item.count - payroll.count, total: item.total - payroll.total };
      return [{ label: 'Lương nhân viên đã trả', ...payroll }, ...(otherStaff.count ? [otherStaff] : [])];
    }),
  ] : [];
  function download() {
    downloadCsv([['Chứng từ', 'Số lượng', 'Trước thuế', 'Thuế', 'Tổng'],
      ...rows.map(row => [row.label, row.count, row.tax === undefined ? '' : row.total - row.tax, row.tax ?? '', row.total]),
      ...(profit ? [[], ['Chỉ tiêu', 'Số tiền (đ)'], ['Lãi sau kiểm kê', profit.adjustedProfit.amount],
        ['Chi phí vận hành', profit.cash.operatingExpenses.total], [profitLabel, profit.profitBeforeTax]] : []),
    ], `juee-ke-toan-${period}${on && period !== 'all' ? `-${on}` : ''}`);
  }
  return <div className={retail ? 'service-split' : undefined}><Panel title={t("Tổng hợp chứng từ")} action={<div className="actions business-filters">
    <ReportPeriodFields period={period} on={on} setPeriod={setPeriod} setOn={setOn}/>
    <button className="plain" type="button" disabled={!report || profitQuery.isLoading} onClick={download}><Download size={16} aria-hidden="true"/> {t("Xuất CSV")}</button>
  </div>}>
    <State query={query}/>
    {report && <div className="table-wrap"><table><thead><tr><th>{t("Chứng từ")}</th><th>{t("Số lượng")}</th><th>{t("Trước thuế")}</th><th>{t("Thuế")}</th><th>{t("Tổng")}</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{t(row.label)}</th><td>{row.count}</td>
        <td>{row.tax === undefined ? '—' : currency.format(row.total - row.tax)}</td>
        <td>{row.tax === undefined ? '—' : currency.format(row.tax)}</td><td>{currency.format(row.total)}</td></tr>)}</tbody></table></div>}
    {report && <div className="list-row"><strong>{t("Tổng chi phí vận hành")}</strong><strong>{currency.format(report.operatingExpenses.total)}</strong></div>}
    <State query={profitQuery}/>
    {profit && <div className="list-row"><div><strong>{t(profitLabel)}</strong>
      <small>{currency.format(profit.adjustedProfit.amount)} {t("lãi sau kiểm kê −")} {currency.format(profit.cash.operatingExpenses.total)} {t("chi phí vận hành")}</small>
    </div><strong>{currency.format(profit.profitBeforeTax)}</strong></div>}
    <p className="muted">{t("Chi phí vận hành tính theo ngày thực chi và được trừ khi tính lợi nhuận. Cột thuế để trống với các phiếu chưa tách thuế.")}</p>
    <p className="muted">{t("Hóa đơn POS tính theo ngày lập và giá trị trước hoàn tiền.")}</p>
  </Panel>{retail && <Panel title={t("Thuế bán lẻ")} action={report && <button type="button" className="plain" aria-haspopup="dialog"
    disabled={action.pending} onClick={() => { action.clearFeedback(); setEditingTax(true); }}>{t("Sửa")}</button>}>
    {report && <p>{t("Thuế cộng sau giảm giá (%)")} <strong>{report.taxBps / 100}%</strong></p>}
    {editingTax && report ? <BusinessDialog title={t("Thuế bán lẻ")} close={() => setEditingTax(false)} pending={action.pending} closeLabel="Hủy">
      <form onSubmit={event => submit(event, form => void action.send('/accounting/tax',
        { taxBps: Math.round(amount(form, 'tax') * 100) }, { method: 'PATCH' }).then(result => { if (result) setEditingTax(false); }))}>
        <TaxField initial={report.taxBps} label={t("Thuế cộng sau giảm giá (%)")}/>
        <button className="button" disabled={action.pending}>{t("Lưu mức thuế")}</button>
      </form>{action.feedback}
    </BusinessDialog> : action.feedback}
  </Panel>}
  </div>;
}

export function Cashbook() {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const [period, setPeriod] = useState<ReportPeriod>('month');
  const [on, setOn] = useState('');
  const [page, setPage] = useState(1);
  const [method, setMethod] = useState('');
  const [selected, setSelected] = useState<JournalEntry>();
  const [creating, setCreating] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const filters = reportParams(period, on);
  if (method) filters.set('method', method);
  const query = useData<Ledger>(`/cashbook?${filters}&page=${page}`);
  const ledger = query.data;

  async function download() {
    setExporting(true);
    setExportError('');
    try {
      const file = await apiBlob(`${root}/cashbook/export?${filters}`);
      downloadFile(file, `juee-so-quy-${period}${on && period !== 'all' ? `-${on}` : ''}${method ? `-${method.toLowerCase()}` : ''}.csv`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Chưa tải được sổ quỹ.');
    } finally {
      setExporting(false);
    }
  }

  return <><Panel title={t("Sổ quỹ")} action={<div className="actions business-filters">
    <ReportPeriodFields period={period} on={on} setPeriod={value => { setPeriod(value); setPage(1); }} setOn={value => { setOn(value); setPage(1); }}/>
    <label>{t("Quỹ")}<select value={method} onChange={event => { setMethod(event.target.value); setPage(1); }}>
      <option value="">{t("Tất cả")}</option><option value="CASH">{t("Tiền mặt")}</option><option value="TRANSFER">{t("Chuyển khoản")}</option>
    </select></label>
    <button className="plain" type="button" onClick={() => void download()} disabled={!ledger || exporting}>
      <Download size={16} aria-hidden="true"/>{exporting ? t("Đang xuất…") : t("Xuất CSV")}</button>
    <button type="button" className="button" aria-haspopup="dialog" onClick={() => setCreating(true)}>
      <Plus size={17} aria-hidden="true"/> {t("Ghi phiếu thu hoặc chi")}</button>
  </div>}>
    <State query={query} empty={ledger?.items.length === 0}/>
    {recorded && <p className="success" role="status">{t("Đã ghi sổ.")}</p>}
    {exportError && <p className="error" role="alert">{exportError}</p>}
    {ledger && <div className="company-metrics">
      <div><small>{t("Đầu kỳ")}</small><strong>{currency.format(ledger.opening)}</strong></div>
      <div><small>{t("Tổng thu")}</small><strong>{currency.format(ledger.income)}</strong></div>
      <div><small>{t("Tổng chi")}</small><strong>{currency.format(ledger.expenses)}</strong></div>
      <div><small>{t("Cuối kỳ")}</small><strong>{currency.format(ledger.closing)}</strong></div>
    </div>}
    {ledger?.items.map(item => <div className="list-row service-list-row" key={`${item.source}:${item.id}`}>
      <div><strong>{item.note}</strong><small>{item.category ?? journalLabels[item.source]} · {date(item.occurredAt)}</small>
        <small>{item.method ? t(paymentMethodLabels[item.method]) : t("Không rõ phương thức")}</small></div>
      <div className="actions">
        <strong>{item.direction === 'IN' ? '+' : '−'}{currency.format(item.amount)}</strong>
        {item.billId && <button type="button" className="plain" onClick={() => setSelected(item)}
          aria-label={t("Xem hóa đơn {0}", item.billId.slice(-8).toUpperCase())}>{t("Xem hóa đơn")}</button>}
        {item.source === 'MEMBER' && <button type="button" className="plain" onClick={() => setSelected(item)}>{t("Xem phiếu thu")}</button>}
        {item.direction === 'OUT' && !item.billId && <button type="button" className="plain" onClick={() => setSelected(item)}>
          {item.source === 'PURCHASE' ? t("Xem phiếu nhập") : item.source === 'PAYROLL' ? t("Xem phiếu lương") : t("Xem phiếu chi")}</button>}
      </div>
    </div>)}
    <Pager page={page} full={ledger?.items.length === 50} onChange={setPage}/>
    {selected && <BusinessDialog title={selected.source === 'MANUAL' ? t("Phiếu chi #{0}", selected.id.slice(-8).toUpperCase()) : t(journalLabels[selected.source])}
      close={() => setSelected(undefined)}>
      <div className="list-row"><div><strong>{selected.note}</strong>{selected.source !== 'PURCHASE' && selected.source !== 'PAYROLL' && <small>{date(selected.occurredAt)}</small>}
        {selected.category && <small>{selected.category}</small>}
        {selected.source !== 'PURCHASE' && selected.source !== 'PAYROLL' && selected.method && <small>{t(paymentMethodLabels[selected.method])}</small>}</div>
        {selected.source !== 'PAYROLL' && <strong>{selected.direction === 'IN' ? '+' : '−'}{currency.format(selected.amount)}</strong>}</div>
      {selected.billId && <BillDetail key={selected.billId} id={selected.billId} cashbook/>}
      {selected.source === 'PURCHASE' && <PurchaseExpenseDetail id={selected.id}/>}
      {selected.payrollMembershipId && selected.payrollPaymentId &&
        <PayrollReceipt path={`/payroll/${selected.payrollMembershipId}/payments/${selected.payrollPaymentId}`}/>}
    </BusinessDialog>}
  </Panel>
    {creating && <CashEntryForm close={() => setCreating(false)} saved={occurredAt => {
      if (period !== 'all') setOn(vietnamLocalTime(occurredAt).slice(0, 10));
      setPage(1);
      setCreating(false);
      setRecorded(true);
    }}/>}
  </>;
}

function CashEntryForm({ close, saved }: { close: () => void; saved: (occurredAt: string) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [direction, setDirection] = useState('IN');
  const isExpense = direction === 'OUT';
  return <BusinessDialog title={t("Ghi phiếu thu hoặc chi")} close={close} pending={action.pending} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => {
      const occurredAt = value(form, 'occurredAt');
      void action.send<{ occurredAt?: string; createdAt: string }>('/cashbook', { direction,
        method: value(form, 'paymentMethod'), amount: amount(form, 'amount'), note: value(form, 'note'),
        ...(isExpense ? { expenseKind: value(form, 'expenseKind') } : { category: value(form, 'category') }),
        ...(occurredAt && { occurredAt: vietnamDateTimeInput(occurredAt) }),
      }, { idempotent: true }).then(result => {
        if (result) saved(result.occurredAt ?? result.createdAt);
      });
    })}>
      <label>{t("Loại phiếu")}<select value={direction} onChange={event => setDirection(event.target.value)}>
        <option value="IN">Thu</option><option value="OUT">Chi</option></select></label>
      <ServicePaymentField neutral/>
      <label>{t("Số tiền (đ)")}<MoneyInput name="amount" min={1} max={1000000000000} required/></label>
      {isExpense ? <label>{t("Nhóm chi phí")}<select name="expenseKind" defaultValue="OTHER" required>
        <option value="" disabled>{t("Chọn nhóm chi phí")}</option>
        {Object.entries(expenseLabels).map(([kind, label]) => <option value={kind} key={kind}>{t(label)}</option>)}
      </select></label> :
        <label>{t("Nhóm thu")}<input name="category" placeholder={t("Ví dụ: Tiền mặt đầu kỳ")} maxLength={120} required/></label>}
      <label>{isExpense ? t("Thời điểm thực chi") : t("Thời điểm thực thu")} {t("(giờ Việt Nam)")}
        <input type="datetime-local" name="occurredAt" min="1970-01-01T07:00"/><small>{t("Để trống để ghi nhận theo giờ hiện tại.")}</small></label>
      <label>{t("Nội dung")}<input name="note" maxLength={120} required/></label>
      <button className="button" disabled={action.pending}>{t("Ghi sổ")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}
