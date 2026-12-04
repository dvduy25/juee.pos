'use client';

import { MoneyInput } from '@/components/money-input';
import { ProductBarcodeButton } from '@/components/barcode-label';
import { ProductImageField } from '@/components/product-image-field';
import { CategorySections } from '@/components/service-categories';
import { DisplayOrderButtons } from '@/components/display-order-buttons';
import { useLanguage } from '@/i18n/language';
import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardList, Pencil, Plus, Search, Utensils } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, Panel, State } from '@/components/business-ui';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { amount, currency, submit, value } from '@/lib/format';
import { salePrice } from '@/lib/sale-price';
import { foodVariantLabel, type Category, type Variant, type ModifierGroup, type Product } from '@/types/catalog';
import { WarehouseListingPicker, type WarehouseListingItem } from './warehouse-listing-picker';
import { DishIngredientsFields, DishRecipeDialog, readDishIngredients } from './dish-recipe';

function VariantFields({ variant, autoSku = false, food }: { variant?: Variant; autoSku?: boolean; food: boolean }) {
  const { t } = useLanguage();
  return <><div className="form-grid form-grid-business">
    {!food && <><label>SKU<input name="sku" required={!autoSku} maxLength={80} defaultValue={variant?.sku}
      placeholder={autoSku ? t("Để trống nếu dùng mã vạch làm SKU") : undefined}/></label>
    <label>{t("Mã vạch")}<input name="barcode" maxLength={80} autoComplete="off" defaultValue={variant?.barcode}
      onKeyDown={event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const price = event.currentTarget.form?.elements.namedItem('price');
        if (price instanceof HTMLInputElement) price.focus();
      }}/></label></>}
    <MoneyInput label={t("Giá bán (đ)")} name="price" min="0" max="1000000000000" required defaultValue={variant?.basePrice}/>
    <label>{food ? t("Tên phiên bản (nếu có)") : t("Kích cỡ")}<input name="size" maxLength={120} defaultValue={variant?.attributes?.size}/></label>
    {!food && <label>{t("Màu")}<input name="color" maxLength={120} defaultValue={variant?.attributes?.color}/></label>}
  </div></>;
}

function variantInput(form: FormData, variant?: Variant) {
  const barcode = value(form, 'barcode');
  return { sku: value(form, 'sku') || barcode || undefined, barcode: barcode || undefined, basePrice: amount(form, 'price'),
    attributes: { size: value(form, 'size') || undefined, color: form.has('color') ? value(form, 'color') || undefined : variant?.attributes?.color } };
}

export function Categories() {
  const { t } = useLanguage();
  const categories = useData<Category[]>('/categories');
  const { role, membership } = useBusiness();
  const action = useAction();
  const [editor, setEditor] = useState<Category | 'new'>();
  const [deleting, setDeleting] = useState<Category>();
  const canEdit = role === 'OWNER' || membership.canEditSharedCatalog;
  const editing = editor === 'new' ? undefined : editor;
  const items = categories.data ?? [];
  function move(item: Category, neighbor: Category, direction: 'up' | 'down') {
    void action.send(`/categories/${item.id}/order`, { neighborId: neighbor.id, direction },
      { method: 'PATCH', message: 'Đã cập nhật thứ tự danh mục.' });
  }
  return <Panel title={t("Danh mục")} action={canEdit &&
    <button type="button" className="button" aria-haspopup="dialog" disabled={action.pending} onClick={() => {
      action.clearFeedback(); setDeleting(undefined); setEditor('new');
    }}><Plus size={17} aria-hidden="true"/> {t("Thêm danh mục")}</button>}>
    <State query={categories} empty={categories.data?.length === 0}/>
    {canEdit && items.length > 1 && <p className="muted">{t("Dùng mũi tên để đổi thứ tự danh mục trên màn hình phục vụ.")}</p>}
    {items.map((item, index) => <div className="list-row" key={item.id}><strong>{item.name}</strong>
      {canEdit && <div className="actions">
        <button type="button" className="plain" aria-label={t("Đưa {0} lên", item.name)} title={t("Đưa {0} lên", item.name)}
          disabled={action.pending || index === 0} onClick={() => move(item, items[index - 1], 'up')}><ArrowUp size={17} aria-hidden="true"/></button>
        <button type="button" className="plain" aria-label={t("Đưa {0} xuống", item.name)} title={t("Đưa {0} xuống", item.name)}
          disabled={action.pending || index === items.length - 1} onClick={() => move(item, items[index + 1], 'down')}><ArrowDown size={17} aria-hidden="true"/></button>
        <button type="button" className="plain" aria-haspopup="dialog" disabled={action.pending}
          onClick={() => { action.clearFeedback(); setDeleting(undefined); setEditor(item); }}>{t("Sửa")}</button>
        <button type="button" className="plain" disabled={action.pending} onClick={() => { setEditor(undefined); setDeleting(item); }}>{t("Xóa")}</button>
      </div>}
    </div>)}
    {canEdit && deleting && <div className="notice">
      <p>{t("Xóa danh mục")} <strong>{deleting.name}</strong>{t("? Các mục thuộc danh mục này sẽ chuyển về chưa phân loại.")}</p>
      <div className="actions">
        <button type="button" className="plain" disabled={action.pending} onClick={() => setDeleting(undefined)}>{t("Hủy")}</button>
        <button type="button" className="button" disabled={action.pending} onClick={async () => {
          if (await action.send(`/categories/${deleting.id}`, undefined, { method: 'DELETE', message: 'Đã xóa danh mục.' })) setDeleting(undefined);
        }}>{t("Xác nhận xóa")}</button>
      </div>
    </div>}
    {canEdit && editor ? <BusinessDialog title={editing ? t("Đổi tên danh mục {0}", editing.name) : t("Thêm danh mục")}
      close={() => setEditor(undefined)} pending={action.pending} closeLabel="Hủy">
      <form onSubmit={event => submit(event, form => {
        void action.send(editing ? `/categories/${editing.id}` : '/categories', { name: value(form, 'name') },
          { method: editing ? 'PATCH' : 'POST', message: editing ? 'Đã sửa danh mục.' : 'Đã thêm danh mục.' })
          .then(result => { if (result) setEditor(undefined); });
      })}>
        <label>{t("Tên danh mục")}<input name="name" defaultValue={editing?.name} required maxLength={120}/></label>
        <button className="button" disabled={action.pending}>{editing ? t("Lưu tên mới") : t("Thêm danh mục")}</button>
      </form>{action.feedback}
    </BusinessDialog> : action.feedback}
  </Panel>;
}

function ProductFields({ product, categories, type, imageFieldVersion }: {
  product?: Product; categories?: Category[]; type?: Product['productType']; imageFieldVersion?: number;
}) {
  const { t } = useLanguage();
  return <><label>{type === 'FOOD' ? t("Tên món") : t("Tên sản phẩm")}<input name="name" required maxLength={120} defaultValue={product?.name}/></label>
    <label>{t("Danh mục")}<select name="category" defaultValue={product?.categoryId ?? ''}><option value="">{t("Chọn danh mục")}</option>
      {categories?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {type === 'FOOD' ? <input type="hidden" name="type" value={product?.productType ?? 'FOOD'}/> :
      <label>{t("Loại sản phẩm")}<select name="type" defaultValue={product?.productType ?? type ?? 'BOTH'}><option value="BOTH">{t("Bán lẻ và nhà hàng")}</option>
        <option value="RETAIL">{t("Bán lẻ")}</option><option value="FOOD">{t("Nhà hàng")}</option></select></label>}
    <label>{t("Mô tả")}<textarea name="description" maxLength={2000} defaultValue={product?.description}/></label>
    <ProductImageField key={imageFieldVersion} current={product?.images[0]}/></>;
}

function productInput(form: FormData) {
  return { name: value(form, 'name'), categoryId: value(form, 'category') || undefined,
    productType: value(form, 'type'), description: value(form, 'description') };
}

function withProductImage(form: FormData, product: object) {
  const image = form.get('image');
  if (!(image instanceof File) || !image.name) return product;
  const body = new FormData();
  body.set('product', JSON.stringify(product));
  body.set('image', image);
  return body;
}

export function RetailCatalog() {
  const { t } = useLanguage();
  const { role, membership } = useBusiness();
  const canEditShared = role === 'OWNER' || membership.canEditSharedCatalog;
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<Product>();
  const [sizeProductId, setSizeProductId] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Product>();
  const [notice, setNotice] = useState('');
  const action = useAction();
  const categories = useData<Category[]>('/categories', 15000);
  const categoryFilter = category ? `&categoryId=${encodeURIComponent(category)}` : '';
  const products = useData<Product[]>(`/products?productType=RETAIL&categoryOrder=1&page=${page}&q=${encodeURIComponent(q)}${categoryFilter}${archived ? '&archived=yes&status=ARCHIVED' : ''}`);
  const sizing = products.data?.find(item => item.id === sizeProductId);
  return <Panel title={t("Sản phẩm bán lẻ")} action={<button className="button" type="button" aria-haspopup="dialog"
    onClick={() => { setNotice(''); setCreating(true); }}>{t("Đăng bán từ kho")}</button>}>
    <div className="menu-list-filters">
      <label>{t("Tìm sản phẩm")}<input value={q} maxLength={100} placeholder={t("Tên, SKU hoặc mã vạch")}
        onChange={event => { setQ(event.target.value); setPage(1); }}/></label>
      <label>{t("Danh mục")}<select value={category} onChange={event => { setCategory(event.target.value); setPage(1); }}>
        <option value="">{t("Mọi danh mục")}</option>
        {categories.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>{t("Trạng thái")}<select value={String(archived)} onChange={event => { setArchived(event.target.value === 'true'); setPage(1); }}>
        <option value="false">{t("Đang bán")}</option><option value="true">{t("Ngừng bán")}</option>
      </select></label>
    </div>
    <State query={products} empty={products.data?.length === 0}/>{action.feedback}
    {notice && <p className="success" role="status">{notice}</p>}
    {!!products.data?.length && !categories.data && <State query={categories}/>}
    {categories.data && <CategorySections items={products.data} grid="menu-dish-list">{item => <div key={item.id}>
      <div className="list-row service-list-row">
        <div className="catalog-product-label">{item.images[0] && <img src={item.images[0]} alt="" loading="lazy"/>}
          <div><strong>{item.name}</strong>
            <small>{item.warehouseItemId ? t("{0} · Tồn {1} {2}", item.variants[0]?.sku ?? '', (item.stock ?? 0) / 1000, item.unit ?? '') : t("Sản phẩm cũ · Chưa liên kết kho")}</small>
            {item.warehouseItemId && item.deductStock === false && <small>{t("Trừ kho thủ công")}</small>}
            {!!item.retailDiscountPercent && <small>{t("Giảm giá sản phẩm {0}%", item.retailDiscountPercent)}</small>}
            {item.variants.map(variant => <small key={variant.id}>{item.variants.length > 1 || variant.attributes?.size
              ? `${variant.attributes?.size || t("Mặc định")} · ` : ''}{currency.format(salePrice(variant))}</small>)}
          </div>
        </div>
        <div className="actions member-row-actions">
          <ProductBarcodeButton product={item}/>
          {item.status === 'ACTIVE' && <DisplayOrderButtons name={item.name} path={`/products/${item.id}/menu-order`} productType="RETAIL"/>}
          {item.warehouseItemId && <button className="plain" type="button" onClick={() => setEditing(item)}>{t("Sửa thông tin bán")}</button>}
          {item.warehouseItemId && item.status === 'ACTIVE' && <button className="plain" type="button" aria-haspopup="dialog"
            onClick={() => setSizeProductId(item.id)}>{t("Cài size và giá")}</button>}
          {(item.warehouseItemId || canEditShared) && (item.status === 'ACTIVE' ? <button className="plain" type="button" onClick={() => setDeleting(item)}>{t("Ngừng bán")}</button> :
            <button className="plain" type="button" disabled={action.pending} onClick={() => void action.send(`/products/${item.id}`,
              { status: 'ACTIVE' }, { method: 'PATCH', message: 'Đã bán lại.' })}>{t("Bán lại")}</button>)}
        </div>
      </div>
      {!item.warehouseItemId && (canEditShared ? <EditProduct product={item} categories={categories.data} food={false}/> :
        item.status === 'ACTIVE' && <RetailBranchSettings product={item}/>)}
    </div>}</CategorySections>}
    <Pager page={page} full={products.data?.length === 50} onChange={setPage}/>
    {creating && <WarehouseListingDialog close={() => setCreating(false)} saved={count => {
      setPage(1);
      setArchived(false);
      setNotice(t("Đã đăng bán {0} mặt hàng.", count));
      setCreating(false);
    }}/>}
    {editing && <RetailListingForm key={editing.id} product={editing} close={() => setEditing(undefined)}/>}
    {sizing && <RetailSizes product={sizing} close={() => setSizeProductId('')}/>}
    {deleting && <ArchiveProduct product={deleting} food={false} close={() => setDeleting(undefined)} removed={() => {
      if (page > 1 && products.data?.length === 1) setPage(page - 1);
      setDeleting(undefined);
    }}/>}
  </Panel>;
}

function RetailSizes({ product, close }: { product: Product; close: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [editor, setEditor] = useState<Variant | 'new'>();
  const editing = editor === 'new' ? undefined : editor;
  const endpoint = `/retail-products/${product.id}/sizes`;
  return <BusinessDialog title={t("Cài size và giá · {0}", product.name)} close={close} pending={action.pending}>
    <p className="muted">{t("Mỗi size có giá riêng và dùng chung tồn kho của sản phẩm.")}</p>
    {product.variants.map(variant => <div className="list-row" key={variant.id}>
      <div><strong>{variant.attributes?.size || t("Mặc định")}</strong><small>{currency.format(salePrice(variant))}</small></div>
      <button type="button" className="plain" disabled={action.pending}
        aria-label={t("Sửa size {0}", variant.attributes?.size || t("Mặc định"))}
        onClick={() => { action.clearFeedback(); setEditor(variant); }}>{t("Sửa")}</button>
    </div>)}
    {!editor && product.variants.length < 30 && <button className="button" type="button" disabled={action.pending}
      onClick={() => { action.clearFeedback(); setEditor('new'); }}><Plus size={17} aria-hidden="true"/> {t("Thêm size")}</button>}
    {editor && <form key={editing?.id ?? 'new'} onSubmit={event => submit(event, form => {
      void action.send(editing ? `${endpoint}/${editing.id}` : endpoint, { size: value(form, 'size'), price: amount(form, 'price') },
        editing ? { method: 'PATCH', message: 'Đã lưu size.' } : { idempotent: true, message: 'Đã thêm size.' })
        .then(result => { if (result) setEditor(undefined); });
    })}>
      <div className="columns">
        <label>{t("Kích cỡ")}<input name="size" placeholder="S, M, L" maxLength={120} defaultValue={editing?.attributes?.size} required/></label>
        <MoneyInput label={t("Giá bán trước thuế (đ)")} name="price" min="0" max="1000000000000"
          defaultValue={editing && (editing.branchPrice ?? editing.basePrice)} required/>
      </div>
      <div className="actions">
        <button type="submit" className="button" disabled={action.pending}>{editing ? t("Lưu size") : t("Thêm size")}</button>
        <button type="button" className="plain" onClick={() => setEditor(undefined)} disabled={action.pending}>{t("Hủy")}</button>
      </div>
    </form>}
    {action.feedback}
  </BusinessDialog>;
}

function RetailBranchSettings({ product }: { product: Product }) {
  const { t } = useLanguage();
  const action = useAction();
  return <details className="business-details"><summary>{t("Giá và tình trạng bán tại chi nhánh")}</summary>
    {product.variants.map(variant => <div key={variant.id}>
      <div className="list-row"><span>{variant.sku}</span><button type="button" className="plain" disabled={action.pending}
        onClick={() => void action.send(`/products/${product.id}/variants/${variant.id}/availability`, { paused: !variant.paused }, { method: 'PATCH' })}>
        {variant.paused ? t("Bán lại") : t("Tạm ngừng bán")}</button></div>
      <BranchPrice product={product} item={variant}/>
    </div>)}
    {action.feedback}
  </details>;
}

const retailListingBatchSize = 50;
const maxRetailListingPrice = 1_000_000_000_000;

function WarehouseListingDialog({ close, saved }: { close: () => void; saved: (count: number) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [selected, setSelected] = useState<WarehouseListingItem[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [reviewPage, setReviewPage] = useState(1);
  const [deductStock, setDeductStock] = useState(true);
  const [priceError, setPriceError] = useState('');
  const [published, setPublished] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const submitting = useRef(false);
  const single = selected.length === 1 && published === 0 ? selected[0] : undefined;
  const start = (reviewPage - 1) * retailListingBatchSize;
  const visibleItems = selected.slice(start, start + retailListingBatchSize);

  async function publish(form: FormData) {
    if (submitting.current) return;
    const missingPrice = selected.findIndex(item => {
      const price = Number(prices[item.id]);
      return !prices[item.id] || !Number.isSafeInteger(price) || price < 0 || price > maxRetailListingPrice;
    });
    if (missingPrice >= 0) {
      action.clearFeedback();
      setReviewPage(Math.floor(missingPrice / retailListingBatchSize) + 1);
      setPriceError(t("Nhập giá bán hợp lệ cho {0}.", selected[missingPrice].name));
      return;
    }
    setPriceError('');
    submitting.current = true;
    setPublishing(true);
    try {
      if (single) {
        const body = withProductImage(form, { warehouseItemId: single.id, price: Number(prices[single.id]),
          size: value(form, 'size') || undefined, description: value(form, 'description'),
          retailDiscountPercent: amount(form, 'retailDiscountPercent'), deductStock });
        if (await action.send('/retail-products', body, { idempotent: true, message: '' })) saved(1);
        return;
      }
      let posted = published;
      for (let offset = 0; offset < selected.length; offset += retailListingBatchSize) {
        const items = selected.slice(offset, offset + retailListingBatchSize)
          .map(item => ({ warehouseItemId: item.id, price: Number(prices[item.id]) }));
        const result = await action.send<{ count: number }>('/retail-products/bulk', { items, deductStock }, { idempotent: true, message: '' });
        if (!result) return;
        posted += result.count;
        setPublished(posted);
        setSelected(selected.slice(offset + items.length));
        setReviewPage(1);
      }
      saved(posted);
    } finally {
      submitting.current = false;
      setPublishing(false);
    }
  }

  return <BusinessDialog title={t("Đăng bán từ kho")} className="retail-listing-dialog" close={() => published ? saved(published) : close()}
    pending={publishing}>
    {!!published && <p className="success" role="status">{t("Đã đăng bán {0} mặt hàng.", published)}</p>}
    <WarehouseListingPicker selected={selected} select={items => { setSelected(items); setReviewPage(1); }} hidden={reviewing}
      next={() => setReviewing(true)}/>
    {selected.length > 0 && <div hidden={!reviewing}>
      <form onSubmit={event => submit(event, form => void publish(form))}>
        {priceError && <p className="error" role="alert">{priceError}</p>}
        <div className="retail-review-items">
          {visibleItems.map(item => <div className="retail-review-row" key={item.id}>
            <div className="retail-listing-name"><strong>{item.name}</strong><small>{item.code}</small></div>
            <MoneyInput label={t("Giá bán trước thuế (đ)")} aria-label={t("Giá bán trước thuế của {0}", item.name)} name={item.id}
              min={0} max={maxRetailListingPrice} required value={prices[item.id] ?? ''} readOnly={publishing}
              onAmountChange={price => { setPriceError(''); setPrices(current => ({ ...current, [item.id]: price })); }}/>
          </div>)}
        </div>
        {!publishing && selected.length > retailListingBatchSize && <Pager page={reviewPage}
          full={start + retailListingBatchSize < selected.length} onChange={setReviewPage}/>}
        {single && <div className="retail-review-details" key={single.id}>
          <label>{t("Kích cỡ (nếu có)")}<input name="size" maxLength={120} placeholder="S, M, L" defaultValue={single.size}/></label>
          <label>{t("Mô tả")}<textarea name="description" maxLength={2000}/></label>
          <RetailDiscountField/>
          <ProductImageField/>
        </div>}
        <StockDeductionSwitch enabled={deductStock} onChange={setDeductStock} pending={publishing}/>
        {action.feedback}
        <div className="retail-listing-footer">
          <button type="button" className="plain" disabled={publishing} onClick={() => {
            action.clearFeedback(); setPriceError(''); setReviewing(false);
          }}>{t("Quay lại chọn mặt hàng")}</button>
          <button type="submit" className="button" disabled={publishing}>
            {publishing ? t("Đang đăng bán…") : t("Đăng bán {0} mặt hàng", selected.length)}
          </button>
        </div>
      </form>
    </div>}
  </BusinessDialog>;
}

function RetailListingForm({ product, close }: { product: Product; close: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [deductStock, setDeductStock] = useState(product.deductStock !== false);
  return <BusinessDialog title={t("Sửa thông tin bán · {0}", product.name)} close={close} pending={action.pending}>
    <form onSubmit={event => submit(event, form => {
      const body = withProductImage(form, {
        description: value(form, 'description'), price: amount(form, 'price'), retailDiscountPercent: amount(form, 'retailDiscountPercent'),
        deductStock: deductStock !== (product.deductStock !== false) ? deductStock : undefined,
        ...(form.has('removeImage') ? { removeImage: true } : {}),
      });
      void action.send(`/retail-products/${product.id}`, body,
        { method: 'PATCH' }).then(result => { if (result) close(); });
    })}>
      <label>{t("Mô tả")}<textarea name="description" maxLength={2000} defaultValue={product.description}/></label>
      <MoneyInput label={product.variants.length > 1 ? t("Giá bán trước thuế · {0} (đ)", product.variants[0]?.attributes?.size || t("Mặc định"))
        : t("Giá bán trước thuế (đ)")} name="price" min="0" max="1000000000000" required defaultValue={product.variants[0]?.basePrice}/>
      <RetailDiscountField product={product}/>
      <StockDeductionSwitch enabled={deductStock} onChange={setDeductStock} pending={action.pending}/>
      <ProductImageField current={product.images[0]}/>
      <button className="button" disabled={action.pending}>{t("Lưu thông tin bán")}</button>
    </form>{action.feedback}
  </BusinessDialog>;
}

function StockDeductionSwitch({ food = false, enabled, pending, onChange }: {
  food?: boolean; enabled: boolean; pending: boolean; onChange: (enabled: boolean) => void;
}) {
  const { t } = useLanguage();
  return <label className="option-switch" title={t("Áp dụng cho đơn bán mới tại chi nhánh này.")}>
    <span>{food ? t("Tự động trừ nguyên liệu khi bán") : t("Tự động trừ tồn kho khi bán")}</span>
    <input type="checkbox" role="switch" checked={enabled} disabled={pending} onChange={event => onChange(event.currentTarget.checked)}/>
    <span className="option-switch-track" aria-hidden="true"/>
  </label>;
}

function DishStockDeduction({ product }: { product: Product }) {
  const action = useAction();
  return <div className="dish-stock-setting">
    <StockDeductionSwitch food enabled={product.deductStock !== false} pending={action.pending} onChange={deductStock => {
      void action.send(`/products/${product.id}/stock-deduction`, { deductStock }, { method: 'PATCH' });
    }}/>
    {action.feedback}
  </div>;
}

function RetailDiscountField({ product }: { product?: Product }) {
  const { t } = useLanguage();
  return <label>{t("Giảm giá sản phẩm (%)")}
    <input name="retailDiscountPercent" type="number" min={0} max={100} step={1} defaultValue={product?.retailDiscountPercent ?? 0} required/>
    <small>{t("Tự áp dụng khi bán lẻ cho mọi size. Nhập 0 để tắt.")}</small>
  </label>;
}

function BranchPrice({ product, item }: { product: Product; item: Variant }) {
  const { t } = useLanguage();
  const action = useAction();
  return <form onSubmit={event => submit(event, form => void action.send(`/products/${product.id}/variants/${item.id}/branch-price`,
    { price: value(form, 'branchPrice') ? amount(form, 'branchPrice') : null }, { method: 'PATCH' }))}>
    <MoneyInput label={t("Giá riêng tại chi nhánh (đ)")} name="branchPrice" min="0" max="1000000000000" defaultValue={item.branchPrice}
      placeholder={t("Dùng giá chung")}/>
    <button className="plain" disabled={action.pending}>{t("Lưu giá chi nhánh")}</button>{action.feedback}
  </form>;
}

function EditProduct({ product, categories, ...editor }: { product: Product; categories?: Category[] } & (
  { food: true; close: () => void; saved: (name: string) => void } | { food: false }
)) {
  const { t } = useLanguage();
  const action = useAction();
  const [imageFieldVersion, setImageFieldVersion] = useState(0);
  const [optionRows, setOptionRows] = useState([0]);
  const { food } = editor;
  const fields = <>
    <ProductFields product={product} categories={categories} type={food ? 'FOOD' : undefined} imageFieldVersion={imageFieldVersion}/>
    {!food && <RetailDiscountField product={product}/>}
    <label>{t("Trạng thái")}<select name="status" defaultValue={product.status}><option value="ACTIVE">{t("Đang bán")}</option><option value="ARCHIVED">{t("Ngừng bán")}</option></select></label>
  </>;
  const content = <>
    <form onSubmit={event => submit(event, form => {
      const patch = productInput(form);
      const body = withProductImage(form, { ...patch, categoryId: patch.categoryId ?? null,
        ...(food ? {} : { retailDiscountPercent: amount(form, 'retailDiscountPercent') }),
        status: value(form, 'status'), removeImage: form.has('removeImage') ? true : undefined });
      void action.send(`/products/${product.id}`, body, { method: 'PATCH' }).then(result => {
        if (!result) return;
        if (editor.food) editor.saved(patch.name);
        else setImageFieldVersion(version => version + 1);
      });
    })}>
      {food ? <><div className="dish-editor-fields">{fields}</div>
        <div className="dish-editor-actions"><button type="submit" className="button" disabled={action.pending}>
          {action.pending ? t("Đang lưu…") : t("Lưu món")}
        </button></div>
      </> : <>{fields}<button className="button" disabled={action.pending}>{t("Lưu sản phẩm")}</button></>}
    </form>
    {product.variants.map((item, index) => <details className="business-details" key={item.id}><summary>{food ? foodVariantLabel(item, index) : t("Biến thể {0}", item.sku)}</summary>
      <form onSubmit={event => submit(event, form => void action.send(`/products/${product.id}/variants/${item.id}`,
        variantInput(form, item), { method: 'PATCH' }))}>
        <VariantFields variant={item} food={food}/><button className="button" disabled={action.pending}>{t("Lưu phiên bản")}</button>
      </form><BranchPrice product={product} item={item}/></details>)}
    <details className="business-details"><summary>{t("Thêm biến thể hoặc size")}</summary><form onSubmit={event => submit(event, (form, element) => {
      void action.send(`/products/${product.id}/variants`, variantInput(form), { reset: element });
    })}><VariantFields food={food}/><button className="button" disabled={action.pending}>{t("Thêm phiên bản")}</button></form></details>
    {product.productType === 'FOOD' && <details className="business-details"><summary>Topping ({product.modifierGroups.length})</summary>
      {product.modifierGroups.map(group => <div className="list-row" key={group.id}><div><strong>{group.name}</strong>
        <small>{group.options.map(option => `${option.name} +${currency.format(option.additionalPrice)}`).join(', ')}</small></div>
        <button className="plain" disabled={action.pending} onClick={() => void action.send(`/products/${product.id}`,
          { modifierGroups: product.modifierGroups.filter(item => item.id !== group.id).map(groupInput) }, { method: 'PATCH' })}>{t("Bỏ nhóm")}</button>
      </div>)}
      <form onSubmit={event => submit(event, (form, element) => {
        const options = optionRows.map(id => ({ name: value(form, `option-${id}`), additionalPrice: amount(form, `option-price-${id}`) }));
        const group = { name: value(form, 'group'), minSelect: amount(form, 'min'), maxSelect: amount(form, 'max'), options };
        void action.send(`/products/${product.id}`, { modifierGroups: [...product.modifierGroups.map(groupInput), group] }, { method: 'PATCH', reset: element })
          .then(result => { if (result) setOptionRows([0]); });
      })}><label>{t("Tên nhóm")}<input name="group" maxLength={120} required/></label><div className="form-grid">
        <label>{t("Chọn tối thiểu")}<input name="min" type="number" min="0" max="10" defaultValue="0" required/></label>
        <label>{t("Chọn tối đa")}<input name="max" type="number" min="1" max="10" defaultValue="1" required/></label></div>
        {optionRows.map(id => <div className="form-grid" key={id}>
          <label>{t("Tên topping")}<input name={`option-${id}`} maxLength={120} required/></label>
          <MoneyInput label={t("Giá thêm (đ)")} name={`option-price-${id}`} min={0} max={1e12} defaultValue={0} required/>
          {optionRows.length > 1 && <button className="plain" type="button" onClick={() => setOptionRows(rows => rows.filter(row => row !== id))}>{t("Bỏ dòng")}</button>}
        </div>)}
        <button className="plain" type="button" disabled={optionRows.length >= 30}
          onClick={() => setOptionRows(rows => [...rows, rows[rows.length - 1] + 1])}>{t("Thêm dòng topping")}</button>
        <button className="button" disabled={action.pending}>{t("Thêm nhóm topping")}</button></form></details>}
    {action.feedback}
  </>;
  return editor.food ? <BusinessDialog title={t("Chỉnh sửa món · {0}", product.name)} close={editor.close}
    pending={action.pending} className="dish-editor-dialog">{content}</BusinessDialog> :
    <details className="business-details"><summary>{t("Chỉnh sửa")} {product.name}</summary>{content}</details>;
}

function groupInput(group: ModifierGroup) {
  return { name: group.name, minSelect: group.minSelect, maxSelect: group.maxSelect,
    options: group.options.map(option => ({ name: option.name, additionalPrice: option.additionalPrice })) };
}

type DishEditor = { kind: 'details' | 'recipe'; product: Product };

export function Catalog({ type }: { type: 'FOOD' | 'RETAIL' }) {
  const { t } = useLanguage();
  const [q, setQ] = useState('');
  const [code, setCode] = useState('');
  const [scannedBarcode, setScannedBarcode] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('active');
  const [category, setCategory] = useState('');
  const [creating, setCreating] = useState(false);
  const [dishEditor, setDishEditor] = useState<DishEditor>();
  const [deleting, setDeleting] = useState<Product>();
  const [notice, setNotice] = useState('');
  const newProduct = useRef<HTMLFormElement>(null);
  const addDish = useRef<HTMLButtonElement>(null);
  const dishEditorButton = useRef<HTMLButtonElement>(null);
  const menuSearch = useRef<HTMLInputElement>(null);
  const { role, membership } = useBusiness();
  const canEdit = role === 'OWNER' || membership.canEditSharedCatalog;
  const food = type === 'FOOD';
  const canManageRecipe = food && (role === 'OWNER' || role === 'MANAGER');
  const categories = useData<Category[]>('/categories', food ? 15000 : undefined);
  const selectedCategory = food && categories.data?.some(item => item.id === category) ? category : '';
  const menuFilters = food ? '&categoryOrder=1' + (selectedCategory ? `&categoryId=${encodeURIComponent(selectedCategory)}` : '') : '';
  const products = useData<Product[]>(!food && code ? `/products?archived=yes&productType=RETAIL&code=${encodeURIComponent(code)}` :
    `/products?productType=${type}&page=${page}&q=${encodeURIComponent(q)}${status === 'archived' ? '&archived=yes&status=ARCHIVED' : ''}${menuFilters}`);
  const action = useAction();
  const dishToEdit = dishEditor && (products.data?.find(item => item.id === dishEditor.product.id) ?? dishEditor.product);

  function closeCreateDish() {
    setCreating(false);
    requestAnimationFrame(() => addDish.current?.focus());
  }

  function openDishEditor(kind: DishEditor['kind'], product: Product, button: HTMLButtonElement) {
    dishEditorButton.current = button;
    setNotice('');
    setDishEditor({ kind, product });
  }

  function closeDishEditor() {
    setDishEditor(undefined);
    requestAnimationFrame(() => (dishEditorButton.current?.isConnected ? dishEditorButton.current : menuSearch.current)?.focus());
  }

  function renderDish(item: Product) {
    const soldOut = item.paused || (item.variants.length > 0 && item.variants.every(variant => variant.paused));
    return <div className={food ? 'menu-dish' : undefined} key={item.id}>
      <div className="list-row">
        <div className="catalog-product-label">
          {item.images[0] ? <img src={item.images[0]} alt="" loading="lazy"/> :
            food && <span className="menu-dish-icon"><Utensils size={22} aria-hidden="true"/></span>}
          <div>
            <strong>{item.name}</strong>
            {item.variants.map((variant, index) => <small key={variant.id}>
              {food ? foodVariantLabel(variant, index) : variant.sku} · {currency.format(salePrice(variant))}
              {!food && variant.barcode && <> {t("· Mã vạch")} {variant.barcode}</>}
              {variant.paused && !soldOut && <> {t("· Tạm ngừng bán tại đây")}</>}
            </small>)}
          </div>
        </div>
        <div className="actions">
          <ProductBarcodeButton product={item}/>
          {food && !item.warehouseItemId && item.status === 'ACTIVE' && <DisplayOrderButtons name={item.name}
            path={`/products/${item.id}/menu-order`} productType="FOOD" sharedCatalog/>}
          <span className={`badge${food && (soldOut || item.recipeStatus === 'MISSING') && item.status === 'ACTIVE' ? ' warning' : ''}`}>
            {item.status !== 'ACTIVE' ? t("Ngừng bán") : item.paused ? t("Hết món") : item.recipeStatus === 'MISSING' ? t("Chưa có định lượng") :
              food && soldOut ? t("Hết món") : t("Đang bán")}
          </span>
          {food && item.recipeStatus === 'LOW' && item.status === 'ACTIVE' && <span className="badge warning">{t("Thiếu nguyên liệu")}</span>}
          {food && (item.recipeStatus !== 'MISSING' || item.paused) && ['OWNER', 'MANAGER'].includes(role) && item.status === 'ACTIVE' && <button type="button"
            className="plain" disabled={action.pending} onClick={() => void action.send(`/products/${item.id}/availability`, { paused: !soldOut },
              { method: 'PATCH', message: soldOut ? 'Đã bán lại món.' : 'Đã đánh dấu hết món.' })}>{soldOut ? t("Bán lại") : t("Đánh dấu hết món")}</button>}
          {canEdit && item.status === 'ACTIVE' && <button type="button" className="plain member-delete" disabled={action.pending}
            aria-label={t("Xóa {0}", item.name)} onClick={() => { setNotice(''); setDeleting(item); }}>{t("Xóa")}</button>}
          {canEdit && item.status === 'ARCHIVED' && <button type="button" className="plain" disabled={action.pending}
            onClick={() => void action.send(`/products/${item.id}`, { status: 'ACTIVE' },
              { method: 'PATCH', message: t("Đã khôi phục {0}.", item.name) })}>{t("Khôi phục")}</button>}
        </div>
      </div>
      <div className={food ? 'menu-dish-tools' : undefined}>
        {canEdit && (food ? <button type="button" className="plain menu-dish-editor-trigger" aria-haspopup="dialog"
          aria-label={t("Chỉnh sửa {0}", item.name)} onClick={event => openDishEditor('details', item, event.currentTarget)}>
          <Pencil size={16} aria-hidden="true"/> {t("Chỉnh sửa")}</button> :
          <EditProduct product={item} categories={categories.data} food={false}/>)}
        {canManageRecipe && !item.warehouseItemId && <>
          <button type="button" className="plain menu-dish-editor-trigger" aria-haspopup="dialog"
            aria-label={t("Định lượng nguyên liệu · {0}", item.name)} onClick={event => openDishEditor('recipe', item, event.currentTarget)}>
            <ClipboardList size={16} aria-hidden="true"/>
            <span>{t("Định lượng tại chi nhánh")} {item.ingredients?.length
              ? `· ${t("{0} nguyên liệu", item.ingredients.length)}` : t("· Chưa thiết lập")}</span>
          </button>
          <DishStockDeduction product={item}/>
        </>}
        {!food && ['OWNER', 'MANAGER'].includes(role) && item.status === 'ACTIVE' && <details className="business-details">
          <summary>{t("Tình trạng bán tại chi nhánh")}</summary>
          {item.variants.map(variant => <div className="list-row" key={variant.id}><span>{variant.sku}</span>
            <button type="button" className="plain" disabled={action.pending}
              onClick={() => void action.send(`/products/${item.id}/variants/${variant.id}/availability`, { paused: !variant.paused },
                { method: 'PATCH', message: variant.paused ? 'Đã bán lại tại chi nhánh.' : 'Đã tạm ngừng bán tại chi nhánh.' })}>
              {variant.paused ? t("Bán lại") : t("Tạm ngừng bán")}
            </button>
          </div>)}
        </details>}
        {role === 'MANAGER' && !canEdit && item.variants.map((variant, index) => <details className="business-details" key={variant.id}>
          <summary>{t("Giá tại chi nhánh ·")} {food ? foodVariantLabel(variant, index) : variant.sku}</summary>
          <BranchPrice product={item} item={variant}/>
        </details>)}
      </div>
    </div>;
  }

  return <div className={!food && canEdit ? 'columns' : undefined}>
    <Panel className={food ? 'menu-list-panel' : undefined} title={food ? t("Danh sách món") : t("Danh sách sản phẩm")}
      action={food && canEdit && <button ref={addDish} type="button" className="button" aria-haspopup="dialog" onClick={() => {
        setNotice('');
        setCreating(true);
      }}><Plus size={17} aria-hidden="true"/> {t("Thêm món")}</button>}>
    {notice && <p className="success" role="status">{notice}</p>}
    <div className={food ? 'menu-list-filters' : 'form-grid form-grid-business'}>
      <label>{food ? t("Tìm món") : t("Tìm sản phẩm")}<span className={food ? 'menu-list-search' : undefined}>
        {food && <Search size={17} aria-hidden="true"/>}
        <input ref={menuSearch} value={q} maxLength={100} autoComplete="off" onChange={event => { setQ(event.target.value); setCode(''); setPage(1); }}
          placeholder={food ? t("Tên món hoặc mã vạch") : t("Tên, SKU hoặc mã vạch")}/>
      </span></label>
      {food && <label>{t("Danh mục")}<select value={selectedCategory} onChange={event => { setCategory(event.target.value); setPage(1); }}>
        <option value="">{t("Mọi danh mục")}</option>
        {categories.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <label>{t("Trạng thái")}<select value={status} onChange={event => { setStatus(event.target.value); setCode(''); setPage(1); }}>
        <option value="active">{t("Đang bán")}</option><option value="archived">{t("Đã xóa hoặc ngừng bán")}</option>
      </select></label>
    </div>
    {!food && <form onSubmit={event => submit(event, (form, element) => {
      const scanned = value(form, 'code');
      if (!scanned) return;
      setQ(''); setPage(1); setCode(scanned); element.reset();
    })}><div className="actions scan-controls"><label>{t("Quét mã vạch hoặc SKU")}<input name="code" maxLength={80} autoComplete="off" placeholder={t("Đặt con trỏ ở đây rồi quét")} required/></label>
      <button className="button">{t("Tra mã")}</button></div></form>}
    {!food && code && <div className="actions"><span>{t("Đang tra mã")} <strong>{code}</strong></span><button type="button" className="plain" onClick={() => setCode('')}>{t("Hiện tất cả")}</button></div>}
    {!food && code && products.data?.length === 0 && canEdit && <button type="button" className="plain" disabled={action.pending} onClick={() => {
      const form = newProduct.current;
      if (!form) return;
      for (const key of ['barcode', 'sku']) {
        const field = form.elements.namedItem(key);
        if (field instanceof HTMLInputElement && (key === 'barcode' || !field.value || field.value === scannedBarcode)) field.value = code;
      }
      const name = form.elements.namedItem('name');
      if (name instanceof HTMLInputElement) name.focus();
      setScannedBarcode(code);
    }}>{t("Thêm sản phẩm với mã")} {code}</button>}
    <State query={products} empty={!food && products.data?.length === 0}/>
    {food && !!products.data?.length && !categories.data && <State query={categories}/>}
    {food && products.isSuccess && !products.data.length && <p className="menu-empty">{t("Chưa có món nào trong danh sách này.")}</p>}
    {food ? categories.data && <CategorySections items={products.data} grid="menu-dish-list">{renderDish}</CategorySections> :
      !!products.data?.length && <div>{products.data.map(renderDish)}</div>}
    {(food || !code) && <Pager page={page} full={products.data?.length === 50} onChange={setPage}/>}{action.feedback}
    {deleting && <ArchiveProduct product={deleting} food={food} close={() => setDeleting(undefined)} removed={() => {
      if (!code && page > 1 && (products.data?.length ?? 0) <= 1) setPage(page - 1);
      setNotice(`Đã xóa ${deleting.name} khỏi danh sách đang bán.`);
      setDeleting(undefined);
    }}/>}
  </Panel>
  {food && canEdit && dishEditor?.kind === 'details' && dishToEdit && <EditProduct key={dishToEdit.id} product={dishToEdit} categories={categories.data}
    food close={closeDishEditor} saved={name => {
      setNotice(t("Đã lưu món {0}.", name));
      closeDishEditor();
    }}/>}
  {canManageRecipe && dishEditor?.kind === 'recipe' && dishToEdit && !dishToEdit.warehouseItemId &&
    <DishRecipeDialog key={dishToEdit.id} product={dishToEdit} close={closeDishEditor} saved={() => {
      setNotice(t("Đã lưu định lượng cho chi nhánh."));
      closeDishEditor();
    }}/>}
  {food && canEdit && creating && <CreateDish categories={categories.data} close={closeCreateDish} created={name => {
    setStatus('active'); setQ(''); setCategory(''); setPage(1);
    setNotice(t("Đã thêm món {0}.", name));
    closeCreateDish();
  }}/>}
  {!food && canEdit && <Panel title={t("Thêm sản phẩm")}><form ref={newProduct} onSubmit={event => submit(event, (form, element) => {
    if (!value(form, 'sku') && !value(form, 'barcode')) {
      const sku = element.elements.namedItem('sku');
      if (sku instanceof HTMLInputElement) { sku.setCustomValidity('Hãy nhập SKU hoặc quét mã vạch.'); sku.reportValidity(); sku.setCustomValidity(''); }
      return;
    }
    void action.send('/products', withProductImage(form, { ...productInput(form), variants: [variantInput(form)] }), { reset: element }).then(result => {
        if (result) {
          setScannedBarcode(''); setStatus('active'); setCode(''); setQ(''); setPage(1);
        }
      });
  })}><ProductFields categories={categories.data} type={type}/><VariantFields autoSku food={false}/>
    <button className="button" disabled={action.pending}>{t("Thêm sản phẩm")}</button></form></Panel>}</div>;
}

function CreateDish({ categories, close, created }: { categories?: Category[]; close: () => void; created: (name: string) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [deductStock, setDeductStock] = useState(true);
  return <BusinessDialog title={t("Thêm món mới")} close={close} pending={action.pending} closeLabel="Hủy" className="dish-editor-dialog">
    <form onSubmit={event => submit(event, form => {
      const product = productInput(form);
      void action.send('/products', withProductImage(form, {
        ...product, variants: [variantInput(form)], deductStock, ingredients: deductStock ? readDishIngredients(form) : undefined,
      })).then(result => { if (result) created(product.name); });
    })}>
      <div className="dish-editor-fields">
        <ProductFields categories={categories} type="FOOD"/>
        <VariantFields autoSku food/>
      </div>
      <StockDeductionSwitch food enabled={deductStock} onChange={setDeductStock} pending={action.pending}/>
      <DishIngredientsFields disabled={!deductStock}/>
      {action.feedback}
      <div className="dish-editor-actions">
        <button type="submit" className="button" disabled={action.pending}>{action.pending ? t("Đang lưu…") : t("Lưu món")}</button>
      </div>
    </form>
  </BusinessDialog>;
}

function ArchiveProduct({ product, food, close, removed }: { product: Product; food: boolean; close: () => void; removed: () => void }) {
  const { t } = useLanguage();
  const action = useAction();
  return <BusinessDialog title={food ? t("Xóa món") : t("Xóa sản phẩm")} close={close} pending={action.pending} closeLabel="Hủy">
    <p>{t("Xóa")} <strong>{product.name}</strong> {t("khỏi danh sách bán ở mọi chi nhánh của doanh nghiệp?")}</p>
    <p className="muted">{t("Các hóa đơn đã lập vẫn giữ thông tin của mặt hàng. Có thể mở lại để bán từ danh sách đã xóa hoặc ngừng bán.")}</p>
    {action.feedback}
    <button type="button" className="button member-delete-confirm" disabled={action.pending} onClick={async () => {
      if (await action.send(`/products/${product.id}`, undefined, { method: 'DELETE' })) removed();
    }}>{action.pending ? t("Đang xóa…") : food ? t("Xác nhận xóa món") : t("Xác nhận xóa sản phẩm")}</button>
  </BusinessDialog>;
}

