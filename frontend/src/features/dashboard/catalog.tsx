'use client';

import { useLanguage } from '@/i18n/language';
import { CategoryOptions, CategorySections } from '@/components/service-categories';
import { seenQrOrders } from '@/lib/seen-qr-orders';
import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { Plus, Search, ShoppingBasket } from 'lucide-react';
import { api } from '@/services/api-client';
import { amount, currency, printReceipt, submit } from '@/lib/format';
import { Pager, Panel, State } from '@/components/business-ui';
import { BarcodeCamera } from '@/components/barcode-camera';
import { BusinessDialog } from '@/components/business-dialog';
import { PaymentSuccess } from '@/components/payment-success';
import { useAction, useBusiness, useData } from '@/hooks/use-business';

import { foodVariantLabel, retailVariantName, type Category, type Variant, type Product } from '@/types/catalog';
import { salePrice } from '@/lib/sale-price';
import { tableMenuHref, tableState, takeawayMenuHref, usesServiceCounter, usesTables, type BuffetSection, type DiningSession, type TableResponse } from '@/types/business';
import { TableOrders, TableService, TakeawayOrderDetail, TakeawayQueue } from './sales';
import { dashboardHref } from './navigation';
import { MenuPhotosButton } from './menu-photos';
import { RetailDiscountCode, useRetailDiscount } from './retail-promotions';
import { AutoPrintSwitch, printPaidReceipt } from './receipt-print';
import { CashTender } from './cash-tender';

type Cart = { product: string; productId: string; variant: Variant; quantity: number; buffetExtra?: boolean; modifierPrice: number; modifierIds: string[]; options: string; key: string };
export function Pos({ takeaway = false }: { takeaway?: boolean } = {}) {
  const { t } = useLanguage();
  return <Suspense fallback={<div className="skeleton" aria-label={t(takeaway ? "Đang tải thực đơn mang về" : "Đang tải quầy bán hàng")}/>}>
    <CounterRoute takeaway={takeaway}/>
  </Suspense>;
}

export function Takeaway() {
  return <Pos takeaway/>;
}

function CounterRoute({ takeaway }: { takeaway: boolean }) {
  const { t } = useLanguage();
  const { branch, mode, role } = useBusiness();
  const params = useSearchParams();
  const table = takeaway ? '' : params.get('table') ?? '';
  const session = params.get('session') ?? '';
  const food = usesTables(mode) || (branch.mode === 'HYBRID' && (!!table || takeaway));
  const olderOrder = params.get('order') ?? '';
  if (takeaway && !session && /^[a-f0-9]{24}$/.test(olderOrder)) return <TakeawayOrderDetail key={olderOrder} orderId={olderOrder}/>;
  if (takeaway && !session && params.get('new') !== '1') return <TakeawayQueue/>;
  if (!food && role === 'WAITER') return <Link className="button" href="/dashboard/tables">{t("Chọn bàn để gọi món")}</Link>;
  return <Counter key={`${food}:${table}:${session}:${takeaway}`} productType={food ? 'FOOD' : 'RETAIL'}
    initialTable={takeaway ? '' : table} expectedSession={session} takeaway={takeaway}/>;
}

function Counter({ productType, initialTable, expectedSession, takeaway }: {
  productType: 'FOOD' | 'RETAIL'; initialTable: string; expectedSession: string; takeaway: boolean;
}) {
  const { t } = useLanguage();
  const { role, root, mode, staffMode } = useBusiness();
  const serviceCounter = usesServiceCounter(mode);
  const router = useRouter();
  const food = productType === 'FOOD';
  const atTable = food && !takeaway;
  const [q, setQ] = useState('');
  const [scanMessage, setScanMessage] = useState<{ text: string; values?: string[]; error: boolean }>();
  const scanning = useRef(0);
  const scanQueue = useRef(Promise.resolve());
  const [scanPending, setScanPending] = useState(false);
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const menu = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const [canObserve, setCanObserve] = useState(true);
  const [cart, setCart] = useState<Cart[]>([]);
  const [sizeChoices, setSizeChoices] = useState<{ key: number; product: Product; variants: Variant[] }[]>([]);
  const nextSizeChoice = useRef(0);
  const sizeChoice = sizeChoices[0];
  const [dish, setDish] = useState<{ product: Product; variant: Variant }>();
  const [dishError, setDishError] = useState('');
  const [customer, setCustomer] = useState('');
  const [selectedTable, setSelectedTable] = useState({ id: productType === 'FOOD' ? initialTable : '', session: productType === 'FOOD' ? expectedSession : '' });
  const [packageId, setPackageId] = useState('');
  const [buffetSection, setBuffetSection] = useState<BuffetSection>('included');
  const tableId = selectedTable.id;
  const [receipt, setReceipt] = useState<{ order: { id: string; items: { id: string; name: string; quantity: number; unitPrice: number }[];
    totalAmount: number; discountAmount: number; taxAmount: number; promotionName?: string }; bill: { id: string; status: string } }>();
  const [printError, setPrintError] = useState(false);
  const [tendered, setTendered] = useState<string>();
  const action = useAction();
  const serviceChange = useAction();
  const categories = useData<Category[]>('/categories', 15000);
  const customers = useData<{ id: string; name: string; phone: string }[]>('/customers', undefined, productType !== 'FOOD' && !staffMode);
  const tables = useData<TableResponse>('/tables', 6000, food);
  const takeaways = useData<DiningSession[]>('/takeaway-sessions', 6000, takeaway || (atTable && !!selectedTable.session));
  const table = tables.data?.tables.find(item => item.id === tableId);
  const tableSession = tables.data?.sessions.find(item => item.id === table?.sessionId);
  const pickup = takeaways.data?.find(item => item.id === selectedTable.session);
  const staleTable = atTable && !!selectedTable.session && selectedTable.session !== table?.sessionId;
  const staleTakeaway = takeaway && !!selectedTable.session && !pickup;
  const currentSession = takeaway ? pickup?.id : staleTable ? undefined : table?.sessionId;
  const viewedSession = takeaway || table ? currentSession ?? selectedTable.session : undefined;
  const activeService = takeaway ? pickup : currentSession ? tableSession : undefined;
  const seenQr = seenQrOrders(root);
  const hasNewQr = activeService?.qrOrderIds?.some(id => !seenQr.has(id));
  useEffect(() => {
    if (currentSession && !selectedTable.session) {
      setSelectedTable(previous => previous.id === tableId && !previous.session ? { ...previous, session: currentSession } : previous);
    }
  }, [currentSession, selectedTable.session, tableId]);
  const buffet = !!activeService?.buffet;
  const packages = tables.data?.buffetPackages ?? [];
  const selectedPackage = packages.find(pack => pack.id === packageId);
  const filters = `q=${encodeURIComponent(q)}${category ? `&categoryId=${category}` : ''}`;
  const menuPath = `/products?productType=FOOD&categoryOrder=1&${filters}${currentSession ? `&tableSessionId=${currentSession}&buffetSection=${buffetSection}` : ''}`;
  const retailProducts = useData<Product[]>(`/products?productType=RETAIL&categoryOrder=1&page=${page}&${filters}`, 10000, !food);
  const menuProducts = useInfiniteQuery({
    queryKey: ['business', root, menuPath, 'menu'],
    queryFn: ({ pageParam }) => api<Product[]>(`${root}${menuPath}&page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, lastPageParam) => lastPage.length === 50 && lastPageParam < 10_000 ? lastPageParam + 1 : undefined,
    enabled: food && (takeaway || !!tables.data),
    refetchInterval: query => query.state.status === 'error' ? false : 5000 * (query.state.data?.pages.length || 1),
  });
  const menuItems = useMemo(() => menuProducts.data &&
    Array.from(new Map(menuProducts.data.pages.flatMap(items => items.map(item => [item.id, item] as const))).values()), [menuProducts.data]);
  const products = food ? menuItems : retailProducts.data;
  const productQuery = food ? menuProducts : retailProducts;
  const { fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError } = menuProducts;
  useEffect(() => {
    if (!more.current || !hasNextPage || isFetching || isFetchNextPageError) return;
    if (typeof IntersectionObserver === 'undefined') {
      setCanObserve(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void fetchNextPage({ cancelRefetch: false });
    });
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [menuPath, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError]);
  const tableClosedForOrders = !!activeService?.checkoutBillId;
  const unsentItems = !!cart.length || !!dish || action.pending || serviceChange.pending || scanPending;
  const movedTable = staleTable || staleTakeaway ? tables.data?.tables.find(item => item.sessionId === selectedTable.session) : undefined;
  const movedHref = staleTable && pickup ? takeawayMenuHref(pickup.id) : movedTable ? tableMenuHref(movedTable) : undefined;
  useEffect(() => {
    if (movedHref && !unsentItems) router.replace(movedHref);
  }, [movedHref, unsentItems, router]);
  const canSelectItems = !action.pending && !serviceChange.pending && !tableClosedForOrders && !staleTakeaway && (!atTable || (!staleTable && !!table));
  const isIncluded = (id: string, extra?: boolean) => buffet && (activeService?.buffetProductIds ? activeService.buffetProductIds.includes(id) : !extra);
  const cartUnitPrice = (item: Cart) => salePrice(item.variant, isIncluded(item.productId, item.buffetExtra)) + item.modifierPrice;
  const subtotal = cart.reduce((total, line) => total + line.quantity * cartUnitPrice(line), 0);
  const discount = useRetailDiscount(cart.map(line => ({ ...line, unitPrice: cartUnitPrice(line) })), subtotal, !food);
  const { pricing, promotion, reduction } = discount;
  const validAmount = Number.isSafeInteger(subtotal);
  const tax = food || !validAmount ? 0 :
    Number((BigInt(subtotal - reduction) * BigInt(pricing.data?.taxBps ?? 0) + 5000n) / 10000n);
  const total = subtotal - reduction + tax;
  const canCheckout = cart.length > 0 && !sizeChoice && canSelectItems && (!atTable || !!currentSession) &&
    !scanPending && validAmount && Number.isSafeInteger(total) && (food || discount.ready);

  async function selectService(id: string) {
    if (unsentItems) return;
    if (id === 'takeaway') {
      if (!currentSession) { router.push(takeawayMenuHref()); return; }
      const result = await serviceChange.send<{ id: string }>('/service-mode', { mode: 'TAKEAWAY', tableId, sessionId: currentSession }, { idempotent: true });
      if (result) router.replace(takeawayMenuHref(result.id));
      return;
    }
    const target = tables.data?.tables.find(item => item.id === id);
    if (!target) { router.push('/dashboard/pos'); return; }
    if (takeaway && currentSession) {
      const result = await serviceChange.send<{ id: string }>('/service-mode', { mode: 'TABLE', tableId: target.id, sessionId: currentSession }, { idempotent: true });
      if (result) router.replace(tableMenuHref({ ...target, sessionId: result.id }));
    } else router.push(tableMenuHref(target));
  }
  function resetResults() {
    setPage(1);
    menu.current?.scrollTo({ top: 0 });
  }
  function chooseBuffetSection(section: BuffetSection) {
    if (section === buffetSection) return;
    setBuffetSection(section);
    setCategory('');
    setDish(undefined);
    resetResults();
  }
  function add(product: Product, variant: Variant, modifierIds: string[] = []) {
    const options = (product.modifierGroups ?? []).flatMap(group => group.options.filter(option => modifierIds.includes(option.id)));
    const key = JSON.stringify([variant.id, [...modifierIds].sort()]);
    const name = food ? product.name : retailVariantName(product.name, variant);
    const modifierPrice = options.reduce((sum, option) => sum + option.additionalPrice, 0);
    setCart(items => items.some(item => item.key === key)
      ? items.map(item => item.key === key ? { ...item, quantity: Math.min(1000, item.quantity + 1) } : item)
      : [...items, { product: name, productId: product.id, variant, quantity: 1, buffetExtra: product.buffetExtra, modifierPrice,
        modifierIds, options: options.map(option => option.name).join(', '), key }]);
  }
  function choose(product: Product, variant: Variant) {
    if (productType === 'FOOD' && product.modifierGroups?.length) {
      setDishError(''); setDish({ product, variant });
    } else add(product, variant);
  }
  function addScanned(product: Product, variant: Variant) {
    if (food && product.modifierGroups?.length) {
      choose(product, variant);
      return;
    }
    choose(product, variant);
    setScanMessage({ text: "Đã thêm {0} · {1}.", values: [retailVariantName(product.name, variant), variant.sku], error: false });
  }
  function closeSizeChoice() {
    setSizeChoices(items => items.slice(1));
  }
  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem('scan');
    if (!(field instanceof HTMLInputElement) || !canSelectItems) return;
    const code = field.value.trim();
    if (!code || code.length > 80) return;
    event.currentTarget.reset();
    queueScan(code);
  }
  function queueScan(code: string) {
    if (!canSelectItems || (food && (scanning.current || dish))) return;
    setScanMessage(undefined);
    scanning.current++;
    setScanPending(true);
    scanQueue.current = scanQueue.current.then(async () => {
      try {
        const params = new URLSearchParams({ productType, code });
        if (food && currentSession) {
          params.set('tableSessionId', currentSession);
          params.set('buffetSection', buffetSection);
        }
        const [product] = await api<Product[]>(`${root}/products?${params}`);
        const barcodes = product?.variants.filter(item => item.barcode === code || item.internalBarcode === code.toUpperCase()) ?? [];
        const matches = product?.scannedVariantIds ? product.variants.filter(item => product.scannedVariantIds?.includes(item.id)) :
          barcodes.length ? barcodes : product?.variants.filter(item => item.sku === code.toUpperCase()) ?? [];
        const variant = matches[0];
        if (product && matches.length > 1 && matches.some(item => !item.paused)) {
          const key = nextSizeChoice.current++;
          setSizeChoices(items => [...items, { key, product, variants: matches }]);
        } else if (product && variant?.paused) {
          setScanMessage({ text: "{0} · {1} đang tạm ngừng bán.", values: [product.name, variant.sku], error: true });
        } else if (product && variant) addScanned(product, variant);
        else setScanMessage({ text: "Không tìm thấy sản phẩm đang bán có mã {0}.", values: [code], error: true });
      } catch (cause) {
        setScanMessage({ text: cause instanceof Error ? cause.message : 'Không thể tra mã vạch.', error: true });
      } finally {
        scanning.current--;
        if (!scanning.current) setScanPending(false);
      }
    });
  }
  async function checkout(method: 'cash' | 'qr' | 'pending') {
    if (!canCheckout || scanning.current) return;
    if (method === 'cash' && !cashEnough) return;
    const payload = { items: cart.map(item => ({ variantId: item.variant.id, quantity: item.quantity, modifierIds: item.modifierIds })), productType,
      tableId: atTable ? tableId : undefined, tableSessionId: currentSession, serviceMode: takeaway ? 'TAKEAWAY' : undefined,
      customerId: customer || undefined, promotionCode: food ? undefined : promotion?.code, expectedTotal: atTable ? undefined : total };
    const result = method !== 'pending'
      ? await action.send<NonNullable<typeof receipt>>('/checkout', { ...payload, method: method === 'cash' ? 'CASH' : 'UNPAID' },
        { idempotent: true, message: method === 'cash' ? 'Đã thu tiền mặt.' : 'Đã lập hóa đơn chờ thanh toán.' })
      : await action.send<{ id: string; tableSessionId?: string }>('/orders', payload, { idempotent: true, message: takeaway ? 'Đã gửi món mang về.' :
        atTable ? `Đã thêm món vào ${table?.name} và chuyển bếp.` : 'Đã tạo đơn chờ thanh toán. Mở Đơn hàng để lập hóa đơn.' });
    if (result) {
      setCart([]); discount.clear(); setCustomer(''); setTendered(undefined);
      if ('bill' in result) {
        if (result.bill.status === 'OPEN') {
          router.push(`/dashboard/payments?bill=${result.bill.id}`);
          return;
        }
        setPrintError(false);
        flushSync(() => setReceipt(result));
        if (result.bill.status === 'PAID') {
          void printPaidReceipt(root, result.bill.id, printReceipt).catch(() => setPrintError(true));
        }
      }
      if (takeaway && !currentSession && 'id' in result && result.tableSessionId) router.replace(takeawayMenuHref(result.tableSessionId));
    } else if (!food) void pricing.refetch();
  }
  const cash = tendered ?? String(total);
  const cashEnough = Number.isSafeInteger(Number(cash)) && Number(cash) >= total;
  const quantity = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartLink = <a className="plain pos-cart-link" href={atTable || viewedSession ? '#table-order-pane' : '#pos-current-cart'}>
    <ShoppingBasket size={17} aria-hidden="true"/> {atTable ? t("Món tại bàn") : takeaway ? t("Món mang về") : t("Giỏ hàng")} ({quantity})
  </a>;
  const categorySelect = <select aria-label={t("Danh mục")} value={category} onChange={event => { setCategory(event.target.value); resetResults(); }}>
    <option value="">{food ? t("Mọi danh mục") : t("Tất cả")}</option>
    {categories.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select>;
  const toolbar = <div className="menu-toolbar">
    {buffet && <div className="menu-buffet-switch" role="group" aria-label={t("Thực đơn buffet")}>
      <button className="plain" type="button" aria-pressed={buffetSection === 'included'} onClick={() => chooseBuffetSection('included')}>{t("Trong gói")}</button>
      <button className="plain" type="button" aria-pressed={buffetSection === 'extra'} onClick={() => chooseBuffetSection('extra')}>{t("Gọi thêm (+ phí)")}</button>
    </div>}
    <div className="menu-filters">
      <label className="menu-search"><Search size={15} aria-hidden="true"/><input type="search"
        aria-label={food ? t("Tìm món") : t("Tìm sản phẩm")} placeholder={food ? t("Tên món hoặc mã vạch") : t("Tên, SKU hoặc mã vạch")}
        value={q} onChange={event => { setQ(event.target.value); resetResults(); }} maxLength={100} autoComplete="off"/></label>
      {categorySelect}
    </div>
    {food && <MenuPhotosButton/>}
    {cartLink}
  </div>;
  const catalog = <Panel className="pos-catalog no-print" title={food ? t("Thực đơn") : t("Chọn sản phẩm")} action={toolbar}>
    {atTable && !initialTable && !table && <p className="muted">{t("Chọn bàn hoặc Mang về để bắt đầu gọi món.")}</p>}
    <form onSubmit={scan}><div className="actions scan-controls"><label>{t("Nhập hoặc quét mã vạch")}<input name="scan" maxLength={80} autoComplete="off"
      disabled={!canSelectItems || (food && scanPending)} placeholder={t("Mã vạch hoặc SKU")} required/></label>
      <button className="button" disabled={!canSelectItems || (food && scanPending)}>{t("Thêm vào giỏ")}</button>
      <BarcodeCamera onRead={queueScan} disabled={!canSelectItems || (food && scanPending)}/></div></form>
    {scanMessage && <p className={scanMessage.error ? 'error' : 'success'} role={scanMessage.error ? 'alert' : 'status'}>{t(scanMessage.text, ...scanMessage.values ?? [])}</p>}
    <State query={food && isFetchNextPageError ? { isLoading: false, error: null } : productQuery} empty={products?.length === 0}/>
    {serviceCounter && productQuery.isSuccess && products?.length === 0 && !q && !category && (role === 'OWNER' || role === 'MANAGER') &&
      <Link className="plain" href="/dashboard/company?tab=products">{t("Đăng bán hàng từ kho")}</Link>}
    {sizeChoice && <BusinessDialog key={sizeChoice.key} title={t("Chọn size · {0}", sizeChoice.product.name)} close={closeSizeChoice}>
      {sizeChoice.variants.map(variant => <div className="list-row" key={variant.id}>
        <div><strong>{variant.attributes?.size || t("Mặc định")}</strong><small>{currency.format(salePrice(variant))}</small></div>
        <button className="plain" type="button" disabled={!canSelectItems || !!variant.paused}
          aria-label={variant.paused ? undefined : t("Chọn size {0}", variant.attributes?.size || t("Mặc định"))}
          onClick={() => { addScanned(sizeChoice.product, variant); closeSizeChoice(); }}>
          {variant.paused ? t("Chưa khả dụng") : t("Chọn")}
        </button>
      </div>)}
    </BusinessDialog>}
    {dish && <BusinessDialog key={dish.variant.id} title={`${dish.product.name}${dish.variant.attributes?.size ? ` · ${dish.variant.attributes.size}` : ''}`}
      close={() => setDish(undefined)} closeLabel="Hủy">
    <form onSubmit={event => submit(event, form => {
      if (!canSelectItems) return;
      const selected = form.getAll('modifier').map(String);
      for (const group of dish.product.modifierGroups) {
        const count = group.options.filter(option => selected.includes(option.id)).length;
        if (count < group.minSelect || count > group.maxSelect) { setDishError(t("Hãy chọn từ {0} đến {1} mục ở {2}.", group.minSelect, group.maxSelect, group.name)); return; }
      }
      add(dish.product, dish.variant, selected); setDish(undefined);
    })}>
      {dish.product.modifierGroups.map(group => <fieldset key={group.id}><legend>{group.name} · {group.minSelect}–{group.maxSelect}</legend>
        {group.options.map(option => <label className="check" key={option.id}><input name="modifier" type="checkbox" value={option.id}/>
          {option.name}{option.additionalPrice > 0 && ` + ${currency.format(option.additionalPrice)}`}</label>)}</fieldset>)}
      {dishError && <p className="error" role="alert">{t(dishError)}</p>}
      <button className="button" disabled={!canSelectItems}>{t("Thêm món")}</button>
    </form></BusinessDialog>}
    <CategorySections items={products} grid="product-grid">{item => <article className="product-tile" key={item.id}>
      {item.images[0] && <img src={item.images[0]} alt="" loading="lazy"/>}<strong>{item.name}</strong>
      {item.variants.map((variant, index) => <button type="button" className="plain" disabled={!canSelectItems || variant.paused || (food && scanPending)} key={variant.id} onClick={() => choose(item, variant)}>
        <span>{productType === 'FOOD' ? foodVariantLabel(variant, index) : [variant.sku, variant.attributes?.size, variant.attributes?.color].filter(Boolean).join(' ')}</span>
        <strong>{isIncluded(item.id, item.buffetExtra) ? t("Trong gói buffet") : currency.format(salePrice(variant))}
          {!food && variant.retailPrice !== undefined && variant.retailPrice < (variant.branchPrice ?? variant.basePrice) &&
            <del>{currency.format(variant.branchPrice ?? variant.basePrice)}</del>}</strong>
        {!variant.paused && <Plus size={19} aria-hidden="true"/>}
        {variant.paused && <small>{productType === 'FOOD' ? t("Hết món") : item.stock !== undefined && item.stock < 1000 ? t("Hết hàng") : t("Tạm ngừng bán")}</small>}</button>)}
    </article>}</CategorySections>
    {food ? hasNextPage && <div className="menu-load-more" ref={more}>
      {isFetchingNextPage && <small role="status">{t("Đang tải thêm món…")}</small>}
      {isFetchNextPageError && <p className="error" role="alert">{t("Chưa tải được các món tiếp theo.")}</p>}
      {(!canObserve || isFetchNextPageError) && <button className="plain" type="button" disabled={isFetching}
        onClick={() => void fetchNextPage({ cancelRefetch: false })}>{isFetchNextPageError ? t("Thử lại") : t("Tải thêm món")}</button>}
    </div> : <Pager page={page} full={products?.length === 50} onChange={next => {
      setPage(next);
      menu.current?.scrollTo({ top: 0 });
    }}/>}
  </Panel>;

  const cartPanel = <Panel id={takeaway ? undefined : 'pos-current-cart'} className="pos-cart no-print" title={food ? t("Món đang chọn") : t("Giỏ hàng")}>
    {atTable && <><State query={tables}/>
      {initialTable && tables.isSuccess && !table && <p className="error">{t("Bàn này không có ở chi nhánh đang chọn.")}</p>}
      {!initialTable && tables.isSuccess && !tables.data.tables.length && <p className="muted">{t("Chi nhánh chưa có bàn để nhận đơn.")}</p>}
      {staleTable && tables.data && <p className="notice">
        {table?.sessionId ? t("Bàn đã có lượt phục vụ khác. Về sơ đồ bàn để mở lượt hiện tại.") : t("Lượt này đã kết thúc. Mở Món đã gọi để xem hóa đơn.")}
      </p>}
      {tableClosedForOrders && <p className="notice">{t("Bàn đã chốt hóa đơn.")}</p>}
      {table && !table.sessionId && !staleTable && <form onSubmit={event => submit(event, form => {
        if (packageId && !selectedPackage) return;
        const buffet = selectedPackage ? { packageId: selectedPackage.id, adults: amount(form, 'adults'), children: amount(form, 'children') } : undefined;
        void action.send<{ id: string }>('/table-sessions', { tableId, buffet }, { message: 'Đã mở lượt phục vụ.' }).then(result => {
          if (result) { setSelectedTable({ id: tableId, session: result.id }); setBuffetSection('included'); resetResults(); }
        });
      })}>
        {(packages.length > 0 || packageId) && <label>{t("Hình thức phục vụ")}<select value={packageId} onChange={event => setPackageId(event.target.value)}>
          <option value="">{t("Gọi món theo giá thực đơn")}</option>
          {packageId && !selectedPackage && <option value={packageId} disabled>{t("Gói đã ngừng dùng")}</option>}
          <CategoryOptions items={packages}>{pack => pack.name}</CategoryOptions>
        </select></label>}
        {selectedPackage && <div className="form-grid form-grid-business">
          <label>{t("Người lớn ·")} {currency.format(selectedPackage.adultPrice)}{t("/khách")}<input name="adults" type="number" min={0} max={1000} defaultValue={table.reservation?.guests ?? 1} required/></label>
          <label>{t("Trẻ em ·")} {currency.format(selectedPackage.childPrice)}{t("/khách")}<input name="children" type="number" min={0} max={1000} defaultValue={0} required/></label>
        </div>}
        <button className="button" disabled={action.pending || scanPending || (!!packageId && !selectedPackage)}>{table.reserved ? t("Đón khách đặt trước") : t("Mở lượt phục vụ")}</button>
      </form>}</>}
    <div className="pos-cart-items">
    {cart.length === 0 && <p className="muted">{productType === 'FOOD' ? t("Chọn món từ thực đơn để bắt đầu.") : t("Chọn sản phẩm để bắt đầu.")}</p>}
      {cart.map(item => <div className="list-row" key={item.key}><div><strong>{item.product}</strong>
        <small>{productType === 'RETAIL' && `${item.variant.sku} · `}{isIncluded(item.productId, item.buffetExtra) && cartUnitPrice(item) === 0 ? t("Trong gói buffet") : currency.format(cartUnitPrice(item))}</small>{item.options && <small>{item.options}</small>}</div><div className="actions">
        <input className="quantity" type="number" min="1" max="1000" aria-label={t("Số lượng {0}", food || item.variant.attributes?.size ? item.product : item.variant.sku)} value={item.quantity}
          disabled={action.pending} onChange={event => setCart(items => items.map(line => line === item
            ? { ...line, quantity: Math.max(1, Math.min(1000, Math.floor(Number(event.target.value)))) } : line))}/>
        <button className="plain" disabled={action.pending} onClick={() => setCart(items => items.filter(line => line !== item))}>{t("Bỏ")}</button>
      </div></div>)}
    </div>
    {productType !== 'FOOD' && !staffMode && <label>{t("Khách hàng")}<select value={customer} onChange={event => setCustomer(event.target.value)}><option value="">{t("Khách lẻ")}</option>
      {customers.data?.map(item => <option key={item.id} value={item.id}>{item.name} · {item.phone}</option>)}</select></label>}
    {!food && <>
      <RetailDiscountCode discount={discount} disabled={action.pending}/>
      <State query={pricing}/>
      {!!reduction && <div className="list-row"><span>{promotion?.name ?? 'Giảm giá'}</span><strong>−{currency.format(reduction)}</strong></div>}
      {!!tax && <div className="list-row"><span>{t("Thuế")}</span><strong>{currency.format(tax)}</strong></div>}
    </>}
    {(!buffet || subtotal > 0) && <div className="list-row pos-total"><strong>{buffet ? t("Tạm tính phụ thu") : atTable ? t("Tạm tính món đang chọn") : t("Tổng tiền")}</strong><strong>{currency.format(total)}</strong></div>}
    {food ? <div className="actions business-filters">
      <button className="button" disabled={!canCheckout} onClick={() => void checkout('pending')}>{takeaway ? t("Gửi đơn mang về") : t("Gửi món vào bàn")}</button>
      {atTable && !table && <Link className="plain" href="/dashboard/tables">{t("Về sơ đồ bàn")}</Link>}
    </div> : <form onSubmit={event => submit(event, () => {
      const method = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
      void checkout(method === 'qr' || method === 'pending' ? method : 'cash');
    })}>
      {!!cart.length && <CashTender due={total} value={cash} onChange={setTendered}/>}
      <AutoPrintSwitch/>
      <div className="actions business-filters"><button className="button" disabled={!canCheckout || !cashEnough}
        value="cash">{t("Thu tiền mặt")}</button>
        <button className="plain" disabled={!canCheckout || !total} value="qr">{t("Thanh toán QR")}</button>
        <button className="plain" disabled={!canCheckout} value="pending">{t("Tạo đơn chờ thanh toán")}</button></div>
    </form>}
    {action.feedback}{productType !== 'FOOD' && <Link className="plain" href="/dashboard/orders">{serviceCounter ? t("Mở đơn bán hàng") : t("Mở đơn hàng")}</Link>}
  </Panel>;

  const servicePicker = food && (!takeaway || !!viewedSession) && <section className="card table-service service-mode-picker no-print" aria-label={t("Hình thức phục vụ")}>
    <label>{t("Phục vụ")}<select value={takeaway ? 'takeaway' : tableId} disabled={unsentItems}
      onChange={event => void selectService(event.target.value)}>
      <option value="" disabled={!!currentSession}>{t("Chọn bàn")}</option>
      <option value="takeaway" disabled={atTable && tableClosedForOrders}>{t("Mang về")}</option>
      {tables.data?.tables.map(item => <option key={item.id} value={item.id}
        disabled={takeaway && !!currentSession && (tableClosedForOrders || !!item.sessionId || !!item.reserved)}>
        {item.name} · {t(tableState(item, tables.data.sessions.find(service => service.id === item.sessionId)).label)}</option>)}
    </select></label>
    {takeaway && viewedSession && !unsentItems && <div className="actions">
      <Link className="plain" href={dashboardHref('takeaway')}>{t("Về danh sách")}</Link>
      <Link className="plain" href={takeawayMenuHref()}>{t("Thêm đơn mang về")}</Link>
    </div>}
    {takeaway && currentSession && <span className="badge">{tableClosedForOrders ? t("Chờ thanh toán") : t("Đơn mang về đang mở")}</span>}
    {serviceChange.feedback}
  </section>;

  if (atTable || (takeaway && viewedSession)) return <div className="counter-workspace food-counter">
    {servicePicker}
    {table && <TableService key={table.id} table={table} service={currentSession ? tableSession : undefined} tables={tables.data?.tables ?? []}
      currentSession={currentSession} unsentItems={unsentItems} onClose={() => router.replace('/dashboard/tables')}/>}
    <div className="columns pos-desk">
      <div ref={menu} className="order-menu" role="region" aria-label={t(takeaway ? "Thực đơn mang về" : "Thực đơn gọi món")} tabIndex={0}>{catalog}</div>
      <TableOrders key={`${tableId}:${viewedSession}`} session={viewedSession || undefined} unsentItems={unsentItems}
        initiallyOpen={takeaway || !!activeService?.checkoutBillId || !!activeService?.paymentRequestedAt ||
          (!!viewedSession && staleTable) || !!hasNewQr} takeaway={takeaway}
        service={activeService} quantity={quantity}>{cartPanel}</TableOrders>
    </div>
  </div>;

  if (takeaway) return <div className="counter-workspace food-counter">
    {!unsentItems && <div className="actions"><Link className="plain" href={dashboardHref('takeaway')}>{t("Về danh sách")}</Link></div>}
    <div className="columns pos-desk">
      <div ref={menu} className="order-menu" role="region" aria-label={t("Thực đơn mang về")} tabIndex={0}>{catalog}</div>
      <div className="pos-counter-side" id="pos-current-cart">{cartPanel}</div>
    </div>
  </div>;

  return <div className="counter-workspace">
    <div className="columns pos-desk">
      <div ref={menu} className="order-menu" role="region" aria-label={t("Danh sách sản phẩm")} tabIndex={0}>{catalog}</div>
      <div className="pos-counter-side">{cartPanel}
        {receipt && <Panel title={t("Hóa đơn vừa thanh toán")} className="print-receipt">
          {receipt.bill.status === 'PAID' && <PaymentSuccess/>}
          <p>{t("Mã hóa đơn")} {receipt.bill.id}</p>
          {receipt.order.items.map(item => <div className="list-row" key={item.id}>{item.name} × {item.quantity} <strong>{currency.format(item.quantity * item.unitPrice)}</strong></div>)}
          {!!receipt.order.discountAmount && <p>{receipt.order.promotionName ?? 'Giảm giá'} · {currency.format(receipt.order.discountAmount)}</p>}
          {!!receipt.order.taxAmount && <p>{t("Thuế")} {currency.format(receipt.order.taxAmount)}</p>}
          <strong>{t("Tổng tiền")} {currency.format(receipt.order.totalAmount)}</strong>
          <button className="button no-print" onClick={() => void printReceipt()}>{t("In hóa đơn")}</button>
          {printError && <p className="error no-print" role="alert">{t("Không mở được trình in. Bấm In hóa đơn để thử lại.")}</p>}
        </Panel>}
      </div>
    </div>
  </div>;
}
