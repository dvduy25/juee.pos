'use client';

import { useLanguage } from '@/i18n/language';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronRight, ClipboardList, Coffee, LocateFixed, MapPin, Minus, Plus, Search, ShoppingBag, UserRound, Utensils, X } from 'lucide-react';
import { api, ApiError, requestKey } from '@/services/api-client';
import { currency, date } from '@/lib/format';
import { Pager } from '@/components/business-ui';
import { BusinessDialog } from '@/components/business-dialog';
import { LanguageSwitch } from '@/components/language-switch';
import { FullscreenButton } from '@/components/fullscreen-button';
import { BuffetCharge } from '@/components/buffet-charge';
import { PaymentSuccess } from '@/components/payment-success';
import { salePrice } from '@/lib/sale-price';
import { itemTiming, useOrderClock, type Preparation } from '@/lib/order-timing';
import { currentPosition, watchLocation, type DevicePosition } from '@/lib/location';
import { foodVariantLabel, type Category, type Product } from '@/types/catalog';
import type { Buffet, BuffetSection } from '@/types/business';

type Menu = { tenant: string; branch: string; mode?: string; table: string; categories: Category[]; products: Product[]; buffet?: boolean; buffetName?: string; demo?: boolean;
  section: BuffetSection; orderState: 'DISABLED' | 'UNCONFIGURED' | 'WAITING' | 'RESERVED' | 'PAYMENT' | 'READY'; serviceId?: string };
type CartLine = { variantId: string; name: string; options: string; unitPrice: number; quantity: number; modifierIds: string[]; note: string; included: boolean };
type SavedOrder = { id: string; createdAt: string; totalAmount: number; status: string;
  items: { id: string; name: string; quantity: number; buffetIncluded?: boolean; cancelReason?: string }[]; kitchen: Omit<Preparation, 'id'>[] };
type Session = { token: string; expiresAt: string; serviceId: string; name?: string };
type GuestName = { name: string; serviceId?: string };
type TablePayment = { requested: boolean; due: number; status?: string; billId?: string; qrAvailable: boolean; buffet?: Buffet };
type GuestActivity = { orders: SavedOrder[]; payment: TablePayment };

async function guestActivity(token: string, legacy: { current: boolean }): Promise<GuestActivity> {
  const headers = { Authorization: `Guest ${token}` };
  if (!legacy.current) {
    try { return await api<GuestActivity>('/guest/activity', 'GET', undefined, headers); }
    catch (cause) {
      if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
      legacy.current = true;
    }
  }
  const [orders, payment] = await Promise.all([
    api<SavedOrder[]>('/guest/orders', 'GET', undefined, headers), api<TablePayment>('/guest/table-payment', 'GET', undefined, headers),
  ]);
  return { orders, payment };
}

type PaymentQr = { paid: true } | { paid: false; billId: string; qrUrl: string; amount: number; reference: string;
  bankAccount: { bank: string; account: string; holder: string }; expiresAt: string };
const statusLabels: Record<string, string> = { PLACED: 'Chờ xác nhận', ACCEPTED: 'Đã nhận', COMPLETED: 'Đã thanh toán', CANCELED: 'Đã hủy',
  NEW: 'Chờ ra món', COOKING: 'Chờ ra món', READY: 'Chờ ra món', SERVED: 'Đã phục vụ' };
const orderStateMessages: Partial<Record<Menu['orderState'], string>> = {
  DISABLED: 'Bàn đã tắt thực đơn QR. Vui lòng gọi nhân viên.',
  UNCONFIGURED: 'Chi nhánh chưa ghim vị trí gọi món QR. Vui lòng gọi nhân viên.',
  RESERVED: 'Bàn đang được giữ chỗ. Vui lòng báo nhân viên.',
  WAITING: 'Bàn chưa mở lượt. Vui lòng báo nhân viên để gửi món.',
};
const needsDifferentName = (cause: unknown) => cause instanceof ApiError && cause.code === 'TABLE_GUEST_NAME_MISMATCH';
const locationRejected = (cause: unknown): cause is ApiError => cause instanceof ApiError && cause.status === 403;

function DishImage({ product }: { product: Product }) {
  return product.images?.[0] ? <img className="guest-img" src={product.images[0]} alt="" loading="lazy"/> :
    <div className="guest-img guest-image-empty" aria-hidden="true"><Utensils size={30}/></div>;
}

function DishDetails({ product, add, close, disabled, included }: { product: Product; add: (item: CartLine) => void; close: () => void; disabled: boolean; included: boolean }) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [variantId, setVariantId] = useState(product.variants.find(item => !item.paused)?.id ?? '');
  const [modifierIds, setModifierIds] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const variant = product.variants.find(item => item.id === variantId);
  const groups = product.modifierGroups ?? [];
  const modifiers = groups.flatMap(group => group.options.filter(option => modifierIds.includes(option.id)));
  const unitPrice = (variant ? salePrice(variant, included) : 0) + modifiers.reduce((sum, option) => sum + option.additionalPrice, 0);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!variant || disabled || variant.paused) return;
    for (const group of groups) {
      const selected = group.options.filter(option => modifierIds.includes(option.id));
      if (selected.length < group.minSelect || selected.length > group.maxSelect) {
        setError(t("Hãy chọn từ {0} đến {1} mục ở nhóm {2}.", group.minSelect, group.maxSelect, group.name));
        return;
      }
    }
    const form = new FormData(event.currentTarget);
    const options = [...(product.variants.length > 1 ? [foodVariantLabel(variant, product.variants.indexOf(variant))] : []), ...modifiers.map(option => option.name)].join(' · ');
    add({ variantId: variant.id, name: product.name, options, unitPrice, quantity, modifierIds, included, note: String(form.get('note') ?? '').trim() });
    close();
  }
  return <dialog ref={dialog} className="guest-dish-dialog card" aria-labelledby="guest-dish-name" onCancel={event => { event.preventDefault(); close(); }}>
    <div className="guest-section-head"><h2 id="guest-dish-name">{product.name}</h2><button className="icon" type="button" onClick={close} aria-label={t("Đóng tùy chọn món")}><X size={21}/></button></div>
    {product.images?.[0] && <img className="guest-dish-photo" src={product.images[0]} alt={product.name}/>}
    {product.description && <p className="muted">{product.description}</p>}
    <form onSubmit={submit}>
      {product.variants.length > 1 && <label>{t("Phiên bản")}<select value={variantId} onChange={event => { setVariantId(event.target.value); setQuantity(1); }}>
        {product.variants.map((item, index) => <option disabled={item.paused} key={item.id} value={item.id}>{foodVariantLabel(item, index)}{!included && ` · ${currency.format(salePrice(item))}`}{item.paused ? t("· Hết món") : ''}</option>)}
      </select></label>}
      {groups.map(group => <fieldset key={group.id}><legend>{group.name}</legend><small>{t("Chọn")} {group.minSelect === group.maxSelect ? group.maxSelect : `${group.minSelect}–${group.maxSelect}`}</small>
        {group.options.map(option => <label className="check guest-option" key={option.id}><input type="checkbox" checked={modifierIds.includes(option.id)}
          onChange={event => {
            const checked = event.target.checked;
            setError('');
            setModifierIds(current => checked ? [...current, option.id] : current.filter(id => id !== option.id));
          }}/><span>{option.name}</span>{option.additionalPrice > 0 && <span>+ {currency.format(option.additionalPrice)}</span>}</label>)}</fieldset>)}
      <label>{t("Ghi chú")}<input name="note" maxLength={500} placeholder={t("Ví dụ ít đá")}/></label>
      {error && <p className="error" role="alert">{t(error)}</p>}
      <div className="guest-dish-footer"><Quantity quantity={quantity} change={setQuantity}/>
        <button className="button" disabled={disabled || !variant || variant.paused}>{t("Thêm món")}{(!included || unitPrice > 0) && ` · ${currency.format(unitPrice * quantity)}`}</button></div>
    </form>
  </dialog>;
}

function Quantity({ quantity, change, disabled = false, max = 50 }: { quantity: number; change: (value: number) => void; disabled?: boolean; max?: number }) {
  const { t } = useLanguage();
  return <div className="guest-quantity">
    <button type="button" className="plain" aria-label={t("Giảm số lượng")} disabled={disabled || quantity <= 1} onClick={() => change(quantity - 1)}><Minus size={16}/></button>
    <span aria-label={t("Số lượng")}>{quantity}</span>
    <button type="button" className="plain" aria-label={t("Tăng số lượng")} disabled={disabled || quantity >= max} onClick={() => change(quantity + 1)}><Plus size={16}/></button>
  </div>;
}

export function InvalidTable() {
  const { t } = useLanguage();
  return <main className="landing"><div className="guest-content">
    <LanguageSwitch/>
    <h1>{t("Mã bàn không hợp lệ")}</h1><p>{t("Hãy quét lại mã QR tại bàn.")}</p>
  </div></main>;
}

export function GuestOrder({ tenantId, tableToken }: { tenantId: string; tableToken: string }) {
  const { language, t } = useLanguage();
  const [menu, setMenu] = useState<Menu>();
  const [session, setSession] = useState<Session>();
  const [guest, setGuest] = useState<GuestName>();
  const [nameInput, setNameInput] = useState('');
  const [nameError, setNameError] = useState('');
  const [locationAllowed, setLocationAllowed] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [orders, setOrders] = useState<SavedOrder[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [section, setSection] = useState<BuffetSection>('included');
  const [selectedId, setSelectedId] = useState<string>();
  const [menuPending, setMenuPending] = useState(true);
  const [reload, setReload] = useState(0);
  const legacyActivity = useRef(false);
  const activityRevision = useRef(0);
  const [busy, setBusy] = useState(false);
  const [menuError, setMenuError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [feedbackInCart, setFeedbackInCart] = useState(false);
  const [tablePayment, setTablePayment] = useState<TablePayment>();
  const [payment, setPayment] = useState<{ qr?: PaymentQr; error?: string }>();
  const [ordersOpen, setOrdersOpen] = useState(false);
  const ordersDialog = useRef<HTMLDialogElement>(null);
  const now = useOrderClock(ordersOpen);
  const retry = useRef<{ signature: string; key: string } | undefined>(undefined);
  const active = useRef(false);
  const total = cart.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const portions = cart.reduce((sum, item) => sum + item.quantity, 0);
  const sessionKey = `juee-guest-${tenantId}-${tableToken}`;
  const locationPath = `/guest/location/${tenantId}/${tableToken}`;
  const canCheckLocation = !!menu && !['DISABLED', 'UNCONFIGURED'].includes(menu.orderState);
  const nameAccepted = !!guest && (!guest.serviceId || guest.serviceId === menu?.serviceId);
  useEffect(() => {
    if (!ordersOpen) return;
    const dialog = ordersDialog.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [ordersOpen]);
  useEffect(() => {
    if (nameAccepted && locationAllowed && menu?.orderState !== 'DISABLED') return;
    setCartOpen(false);
    setSelectedId(undefined);
  }, [nameAccepted, locationAllowed, menu?.orderState]);
  useEffect(() => {
    setLocationAllowed(false);
    setLocationError('');
    try {
      const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null;
      if (saved?.token && new Date(saved.expiresAt) > new Date()) {
        setSession(saved);
        if (saved.name) setGuest({ name: saved.name, serviceId: saved.serviceId });
      }
    } catch { /* Continue with a new session if the browser cannot restore it. */ }
  }, [sessionKey]);

  useEffect(() => {
    if (!locationAllowed || !canCheckLocation || menu?.demo) return;
    let current = true;
    let checking = false;
    let nextCheck = 0;
    function rejectLocation(message: string) {
      if (!current) return;
      setLocationAllowed(false);
      setLocationError(message);
    }
    const stop = watchLocation(position => {
      if (active.current || checking || Date.now() < nextCheck) return;
      checking = true;
      nextCheck = Date.now() + 4000;
      void api(locationPath, 'POST', { position }).catch(cause => {
        if (cause instanceof ApiError && (cause.status === 403 || cause.status === 401)) rejectLocation(cause.message);
      }).finally(() => { checking = false; });
    }, cause => rejectLocation(cause.message));
    return () => { current = false; stop(); };
  }, [canCheckLocation, locationAllowed, locationPath, menu?.demo]);
  useEffect(() => {
    let current = true;
    let inFlight = false;
    setMenuError(''); setMenuPending(true);
    const q = search.trim();
    const query = new URLSearchParams({ page: String(page), section, ...(categoryId ? { categoryId } : {}), ...(q ? { q } : {}) });
    async function loadMenu(showError = false) {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api<Menu>(`/guest/menu/${tenantId}/${tableToken}?${query}`);
        if (current) { setMenu(result); setMenuError(''); }
      } catch (cause) {
        if (current && showError) setMenuError(cause instanceof Error ? cause.message : 'Không tải được thực đơn.');
      } finally {
        inFlight = false;
        if (current) setMenuPending(false);
      }
    }
    const timer = window.setTimeout(() => void loadMenu(true), search ? 250 : 0);
    const refresh = window.setInterval(() => { if (!document.hidden) void loadMenu(); }, 25000);
    const resume = () => { if (!document.hidden) void loadMenu(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    return () => {
      current = false; window.clearTimeout(timer); window.clearInterval(refresh);
      document.removeEventListener('visibilitychange', resume); window.removeEventListener('focus', resume);
    };
  }, [tenantId, tableToken, page, categoryId, search, reload, section]);

  useEffect(() => {
    if (!session) return;
    const { token } = session;
    let current = true;
    let inFlight = false;
    async function getOrders() {
      if (active.current || inFlight || document.hidden) return;
      const revision = activityRevision.current;
      inFlight = true;
      const isCurrent = () => current && !active.current && revision === activityRevision.current;
      try {
        const result = await guestActivity(token, legacyActivity);
        if (isCurrent()) { setOrders(result.orders); setTablePayment(result.payment); }
      } catch (cause) {
        if (isCurrent() && cause instanceof ApiError && cause.status === 401) {
          setSession(undefined); setOrders([]); setTablePayment(undefined); setPayment(undefined); setOrdersOpen(false);
          setSection('included'); setPage(1); setCategoryId(''); setSelectedId(undefined); setReload(count => count + 1);
          if (needsDifferentName(cause)) { setGuest(undefined); setNameError(cause.message); }
          else setError(cause.message);
          try { sessionStorage.removeItem(sessionKey); } catch {}
        }
      } finally { inFlight = false; }
    }
    void getOrders();
    const refresh = window.setInterval(getOrders, 5000);
    document.addEventListener('visibilitychange', getOrders);
    window.addEventListener('focus', getOrders);
    return () => {
      current = false; window.clearInterval(refresh);
      document.removeEventListener('visibilitychange', getOrders); window.removeEventListener('focus', getOrders);
    };
  }, [session, sessionKey]);

  async function freshPosition() {
    if (menu?.demo) return;
    try { return await currentPosition(); }
    catch (cause) {
      setLocationAllowed(false);
      setLocationError(cause instanceof Error ? cause.message : 'Không thể xác nhận vị trí.');
      throw cause;
    }
  }

  async function verifyLocation() {
    if (active.current || !canCheckLocation) return;
    active.current = true; setBusy(true); setLocationError('');
    try {
      await api(locationPath, 'POST', { position: await freshPosition() });
      setLocationAllowed(true);
    } catch (cause) {
      setLocationError(cause instanceof Error ? cause.message : 'Không thể xác nhận vị trí.');
    } finally { active.current = false; setBusy(false); }
  }

  async function enterName(confirmTable: boolean) {
    if (active.current || !locationAllowed) return;
    const name = nameInput.trim().replace(/\s+/gu, ' ');
    if (!name) { setNameError('Hãy nhập tên để gọi món tại bàn.'); return; }
    active.current = true; setBusy(true); setNameError('');
    try {
      const position = await freshPosition();
      setError(''); setNotice(''); setFeedbackInCart(false);
      if (confirmTable) {
        await connect(position, name);
        setNotice('Đã xác nhận tên. Bàn đang ăn.');
      } else {
        const result = await api<{ serviceId?: string }>(`/guest/name-check/${tenantId}/${tableToken}`, 'POST', { name, position });
        setGuest({ name, serviceId: result.serviceId });
        if (menu?.serviceId !== result.serviceId) setReload(count => count + 1);
      }
    } catch (cause) {
      if (locationRejected(cause)) { setLocationAllowed(false); setLocationError(cause.message); }
      else setNameError(cause instanceof Error ? cause.message : 'Chưa xác nhận được tên. Vui lòng thử lại.');
    }
    finally { active.current = false; setBusy(false); }
  }

  function editName(message = '') {
    setNameInput(guest?.name ?? '');
    setGuest(undefined);
    setNameError(message);
  }

  async function connect(position: DevicePosition | undefined, name: string) {
    const next = { ...await api<Session>(`/guest/sessions/${tenantId}/${tableToken}`, 'POST', { position, name }), name };
    if (session?.serviceId !== next.serviceId) {
      setOrders([]); setTablePayment(undefined); setPayment(undefined); setOrdersOpen(false);
      retry.current = undefined;
    }
    setSession(next);
    setGuest({ name, serviceId: next.serviceId });
    setMenu(current => current?.orderState === 'READY' && !current.serviceId ? { ...current, serviceId: next.serviceId } : current);
    try { sessionStorage.setItem(sessionKey, JSON.stringify(next)); } catch {}
    setReload(count => count + 1);
    return next;
  }

  async function join() {
    if (active.current || !locationAllowed || !guest || !nameAccepted || menu?.orderState !== 'READY') return;
    setFeedbackInCart(false);
    active.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await connect(await freshPosition(), guest.name);
      setNotice('Đã xác nhận tên. Bàn đang ăn.');
    } catch (cause) {
      if (locationRejected(cause)) { setLocationAllowed(false); setLocationError(cause.message); }
      else if (cause instanceof ApiError && needsDifferentName(cause)) editName(cause.message);
      else setError(cause instanceof Error ? cause.message : 'Không thể xác nhận vị trí.');
    }
    finally { active.current = false; setBusy(false); }
  }

  async function send() {
    if (active.current || !locationAllowed || !guest || !nameAccepted || !cart.length || menu?.orderState !== 'READY' || billFinalized) return;
    setFeedbackInCart(true);
    activityRevision.current++;
    active.current = true; setBusy(true); setError(''); setNotice('');
    const items = cart.map(({ variantId, quantity, modifierIds, note }) => ({ variantId, quantity, modifierIds, note }));
    try {
      const existing = verified && session && Date.parse(session.expiresAt) > Date.now() ? session : undefined;
      const position = await freshPosition();
      const connected = existing ?? await connect(position, guest.name);
      const signature = JSON.stringify([connected.token, items]);
      if (retry.current?.signature !== signature) retry.current = { signature, key: requestKey() };
      const headers = { Authorization: `Guest ${connected.token}`, 'Idempotency-Key': retry.current.key };
      const sent = await api<Pick<SavedOrder, 'status'>>('/guest/orders', 'POST', { items, position }, headers);
      const activity = await guestActivity(connected.token, legacyActivity).catch(() => undefined);
      if (activity) { setOrders(activity.orders); setTablePayment(activity.payment); }
      retry.current = undefined; setCart([]);
      setNotice(sent.status === 'ACCEPTED' ? 'Đã gửi món tới bếp.' : 'Đã gửi món. Nhân viên sẽ xác nhận đơn.');
      setReload(count => count + 1);
    } catch (cause) {
      if (locationRejected(cause)) { setLocationAllowed(false); setLocationError(cause.message); }
      else if (cause instanceof ApiError && needsDifferentName(cause)) editName(cause.message);
      else setError(cause instanceof Error ? cause.message : 'Không thể gửi món.');
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 409)) setReload(count => count + 1);
    }
    finally { active.current = false; setBusy(false); }
  }

  async function pay(request: boolean) {
    if (!session || active.current) return;
    activityRevision.current++;
    active.current = true; setBusy(true);
    setPayment(undefined);
    const headers = { Authorization: `Guest ${session.token}` };
    try {
      if (request) await api('/guest/table-payment/request', 'POST', undefined, headers);
      else setPayment({ qr: await api<PaymentQr>('/guest/table-payment/qr', 'POST', undefined, headers) });
      setTablePayment(await api<TablePayment>('/guest/table-payment', 'GET', undefined, headers));
    } catch (cause) {
      setPayment({ error: cause instanceof Error ? cause.message : 'Chưa thực hiện được yêu cầu tính tiền.' });
    } finally { active.current = false; setBusy(false); }
  }

  const verified = !!menu?.serviceId && menu.serviceId === session?.serviceId && nameAccepted && guest?.name === session?.name;
  const billFinalized = menu?.orderState === 'PAYMENT' || (verified && !!tablePayment?.status);
  const canOrder = locationAllowed && nameAccepted && menu?.orderState === 'READY' && !billFinalized;
  const canChoose = locationAllowed && nameAccepted && canCheckLocation && !billFinalized;
  const orderMessage = billFinalized ? "Lượt này đã chốt hóa đơn. Mở Món đã gọi để xem và thanh toán." : menu && orderStateMessages[menu.orderState];
  const buffet = verified && tablePayment ? !!tablePayment.buffet : !!menu?.buffet;
  const included = !!menu?.buffet && menu.section === 'included';
  const selected = menu?.products.find(product => product.id === selectedId);
  const qr = payment?.qr;
  const feedback = <>{error && <p className="error" role="alert">{t(error)}</p>}{notice && <p className="success" role="status">{t(notice)}</p>}</>;
  const cartFeedbackHere = feedbackInCart && (cartOpen || !!cart.length || !notice) && menu?.orderState !== 'DISABLED';

  const cartContents = <>
    {!cart.length && <p className="muted">{t("Bạn chưa chọn món.")}</p>}
    <div className="guest-cart-list">{cart.map((item, index) => <div className="guest-cart-row" key={index}>
      <div><strong>{item.name}</strong>{item.options && <small>{item.options}</small>}{item.note && <small>{item.note}</small>}</div>
      <strong>{item.included && !item.unitPrice ? t("Trong gói buffet") : currency.format(item.quantity * item.unitPrice)}</strong>
      <Quantity quantity={item.quantity} max={1000} disabled={busy} change={quantity => setCart(lines => lines.map((line, position) => position === index ? { ...line, quantity } : line))}/>
      <button className="plain" type="button" disabled={busy} onClick={() => setCart(lines => lines.filter((_, position) => index !== position))}>{t("Bỏ")}</button>
    </div>)}</div>
    {cart.length > 0 && (!buffet || total > 0) && <div className="list-row guest-total">{buffet ? t("Tạm tính phụ thu") : t("Tổng tiền")} <strong>{currency.format(total)}</strong></div>}
    <button className="button guest-send" type="button" disabled={busy || !canOrder || !cart.length} onClick={() => void send()}>
      {busy ? t("Đang xử lý…") : t("Gửi món vào bàn")}</button>
    {cart.length > 0 && orderMessage && !billFinalized && <p className="guest-location-note" role="status">{t(orderMessage)}</p>}
    {canOrder && !verified && <small className="muted">{t("Thiết bị sẽ hỏi quyền vị trí để gửi món.")}</small>}
    {cartFeedbackHere && feedback}
    {cartOpen && !cart.length && notice && session && <button className="plain" type="button"
      onClick={() => { setCartOpen(false); setOrdersOpen(true); }}>{t("Món đã gọi")}</button>}
  </>;

  function chooseDish(product: Product) {
    const variant = product.variants[0];
    if (product.variants.length !== 1 || variant.paused || product.modifierGroups?.length) {
      setSelectedId(product.id);
      return;
    }
    const unitPrice = salePrice(variant, included);
    setCart(lines => {
      const index = lines.findIndex(item => item.variantId === variant.id && item.included === included &&
        item.unitPrice === unitPrice && !item.modifierIds.length && !item.note);
      if (index !== -1) return lines.map((item, position) => position === index ? { ...item, quantity: Math.min(1000, item.quantity + 1) } : item);
      return lines.length < 50 ? [...lines, { variantId: variant.id, name: product.name, options: '', unitPrice,
        quantity: 1, modifierIds: [], included, note: '' }] : lines;
    });
  }

  const showCartBar = canCheckLocation && locationAllowed && nameAccepted && portions > 0 && !cartOpen;
  return <main className="landing guest-order-page" data-theme={menu?.mode === 'CAFE' ? 'CAFE' : 'RESTAURANT'}>
    <div className="guest-content" data-cart-bar={showCartBar ? '' : undefined}>
    <header className="guest-header"><div className="guest-top" data-fullscreen-header>
      <div className="guest-venue"><span className="guest-venue-icon">{menu?.mode === 'CAFE' ? <Coffee size={22} aria-hidden="true"/> : <Utensils size={22} aria-hidden="true"/>}</span>
        <div><strong>{menu?.tenant ?? 'JUEE POS'}</strong>{menu && <small>{menu.branch}</small>}</div></div>
      <div className="access-header-tools" data-fullscreen-actions><LanguageSwitch/><FullscreenButton/></div></div>
      <div className="guest-heading"><div><h1>{menu ? t("Thực đơn · {0}", menu.table) : t("Thực đơn tại bàn")}</h1>
        {menu?.buffetName && <p className="muted">{menu.buffetName}</p>}</div>
        <div className="actions business-filters">
          {canOrder && (verified ? <span className="guest-verified"><Check size={16} aria-hidden="true"/> {t("Đã xác nhận bàn")}</span> :
            <button type="button" className="plain guest-locate" onClick={() => void join()} disabled={busy}>
              <LocateFixed size={17} aria-hidden="true"/> {t("Xác nhận vị trí")}</button>)}
          {session && (verified || session.serviceId !== menu?.serviceId || !session.name) && <button className="plain" type="button" aria-haspopup="dialog" onClick={() => setOrdersOpen(true)}>
            <ClipboardList size={17} aria-hidden="true"/> {t("Món đã gọi")}{orders.length > 0 && <span className="badge">{orders.length}</span>}</button>}
        </div>
      </div>
      {canCheckLocation && locationAllowed && nameAccepted && <div className="guest-name-label">
        <UserRound size={16} aria-hidden="true"/><span>{t('Tên gọi món')}: <strong>{guest.name}</strong></span>
        {!verified && <button type="button" className="plain" disabled={busy} onClick={() => editName()}>{t('Đổi tên')}</button>}
      </div>}
      {orderMessage && (!cart.length || menu?.orderState === 'DISABLED' || billFinalized) &&
        <p className="guest-location-note">{menu?.orderState === 'UNCONFIGURED' && <MapPin size={16} aria-hidden="true"/>}{t(orderMessage)}</p>}
      {!cartFeedbackHere && feedback}
    </header>
    {menuError && <div className="error" role="alert">{menuError} <button type="button" className="plain" onClick={() => setReload(count => count + 1)}>{t("Thử lại")}</button></div>}
    {!menu && menuPending && <div className="skeleton" role="status" aria-label={t("Đang tải thực đơn")}/>}
    {canCheckLocation && !locationAllowed && <section className="card guest-name-card" aria-labelledby="guest-location-title">
      <span className="guest-venue-icon"><MapPin size={22} aria-hidden="true"/></span>
      <h2 id="guest-location-title">{t(menu?.demo ? 'Thực đơn dùng thử' : 'Xác nhận vị trí tại cửa hàng')}</h2>
      <p className="muted">{t(menu?.demo ? 'Bạn có thể gửi món vào bàn mẫu để thử quy trình phục vụ.' : 'Bạn cần ở trong khu vực cửa hàng để nhập tên và gọi món.')}</p>
      {locationError && <p className="error" role="alert">{t(locationError)}</p>}
      <button className="button" type="button" disabled={busy} onClick={() => void verifyLocation()}>{t(menu?.demo ?
        busy ? 'Đang xử lý…' : 'Vào bàn mẫu' : busy ? 'Đang lấy vị trí…' : 'Xác nhận vị trí')}</button>
    </section>}
    {menu && canCheckLocation && locationAllowed && !nameAccepted && <section className="card guest-name-card" aria-labelledby="guest-name-title">
      <span className="guest-venue-icon"><UserRound size={22} aria-hidden="true"/></span>
      <h2 id="guest-name-title">{t('Nhập tên để gọi món')}</h2>
      <p className="muted">{t('Mỗi bàn dùng một tên trong suốt lượt phục vụ. Thiết bị khác tại bàn dùng cùng tên.')}</p>
      <form onSubmit={event => { event.preventDefault(); void enterName(menu.orderState === 'READY'); }}>
        <label>{t('Tên gọi món')}<input name="name" autoComplete="given-name" required maxLength={80} value={nameInput}
          onChange={event => { setNameInput(event.target.value); setNameError(''); }}/></label>
        {nameError && <p className="error" role="alert">{t(nameError)}</p>}
        <button className="button" disabled={busy}>{busy ? t('Đang xử lý…') : t(menu.orderState === 'READY' ? 'Xác nhận tên' : 'Xem thực đơn')}</button>
      </form>
    </section>}
    {menu && canCheckLocation && locationAllowed && nameAccepted && <div className="columns guest-columns"><section aria-label={t("Danh sách món")}>
      {buffet && <div className="guest-categories" role="group" aria-label={t("Thực đơn buffet")}>
        <button className="plain" type="button" aria-pressed={section === 'included'} onClick={() => { setSection('included'); setPage(1); setCategoryId(''); setSelectedId(undefined); }}>{t("Món trong gói")}</button>
        <button className="plain" type="button" aria-pressed={section === 'extra'} onClick={() => { setSection('extra'); setPage(1); setCategoryId(''); setSelectedId(undefined); }}>{t("Món gọi thêm có tính phí")}</button>
      </div>}
      <div className="guest-menu-tools">
        <label className="guest-search"><Search size={18} aria-hidden="true"/><input type="search" aria-label={t("Tìm món")} placeholder={t("Tìm món")} value={search} maxLength={100}
          onChange={event => { setSearch(event.target.value); setPage(1); }}/></label>
        <div className="guest-categories" role="group" aria-label={t("Danh mục món")}>
          {[{ id: '', name: 'Tất cả' }, ...menu.categories].map(item => <button type="button" className="plain" key={item.id}
            aria-pressed={item.id === categoryId} onClick={() => { setCategoryId(item.id); setPage(1); }}>{item.name}</button>)}
        </div>
      </div>
      {menuPending || menu.section !== section ? <div className="skeleton" role="status" aria-label={t("Đang tải món")}/> : !menuError && <>
        {!menu.products.length && <p className="muted">{t("Không tìm thấy món phù hợp.")}</p>}
        <div className="guest-menu">{menu.products.map(product => {
          const availableVariants = product.variants.filter(item => !item.paused);
          const pricedVariants = availableVariants.length ? availableVariants : product.variants;
          return <article className="card guest-item" key={product.id}>
          <button className="guest-item-preview" type="button" aria-label={t("Xem chi tiết {0}", product.name)}
            onClick={() => setSelectedId(product.id)}><DishImage product={product}/></button>
          <div className="guest-item-body"><h2><button className="guest-dish-title" type="button" onClick={() => setSelectedId(product.id)}>{product.name}</button></h2>
            {product.description && <p className="muted">{product.description}</p>}
            <div className="guest-item-price"><strong>{included ? t("Trong gói buffet") : pricedVariants.length ? currency.format(Math.min(...pricedVariants.map(item => salePrice(item)))) : t("Chưa có giá")}</strong>
              {!availableVariants.length ? (product.variants.length > 0 && <span className="badge warning">{t("Hết món")}</span>) :
                <button type="button" className="button guest-add" aria-label={t("Chọn {0}", product.name)}
                  disabled={busy || !canChoose || cart.length >= 50} onClick={() => chooseDish(product)}><Plus size={20} aria-hidden="true"/></button>}</div>
          </div></article>})}</div>
        {(page > 1 || menu.products.length === 50) && <Pager page={page} full={menu.products.length === 50} onChange={setPage}/>}
      </>}
    </section>{!cartOpen && <aside className="guest-sidebar" aria-label={t("Giỏ hàng")}>
      <section id="guest-cart" className="card business-panel guest-cart">
        <h2><ShoppingBag size={19} aria-hidden="true"/> {t("Món đang chọn")} {portions > 0 && <span className="badge">{portions}</span>}</h2>
        {cartContents}
      </section>
    </aside>}</div>}
    {ordersOpen && <dialog ref={ordersDialog} className="guest-dish-dialog guest-orders-dialog card" aria-labelledby="guest-orders-title"
      onCancel={event => { event.preventDefault(); setOrdersOpen(false); }}>
      <div className="guest-section-head"><h2 id="guest-orders-title">{t("Món đã gọi của bàn")}</h2>
        <button className="icon" type="button" aria-label={t("Đóng món đã gọi")} onClick={() => setOrdersOpen(false)}><X size={21}/></button></div>
      {!orders.length && <p className="muted">{t("Bàn chưa gọi món.")}</p>}
      {orders.map(order => <div className="guest-order" key={order.id}>
        <div className="list-row"><div><strong>{statusLabels[order.status]}</strong><small>{date(order.createdAt)}</small></div>
          {(!buffet || order.totalAmount > 0) && <strong>{currency.format(order.totalAmount)}</strong>}</div>
        {order.items.map(item => {
          const preparation = order.kitchen.find(kitchen => kitchen.orderItemId === item.id);
          const status = item.cancelReason ? 'CANCELED' : preparation?.status ?? order.status;
          const timing = itemTiming(order.createdAt, status, preparation?.servedAt, now, language);
          return <div className="list-row" key={item.id}><div>{item.name} × {item.quantity}{item.buffetIncluded && <small>{t("Trong gói buffet")}</small>}</div>
            <div><small>{statusLabels[status]}</small>{item.cancelReason && <small>{item.cancelReason}</small>}
              {timing && timing !== statusLabels[status] && <small>{timing}</small>}</div></div>;
        })}
      </div>)}
        {tablePayment && (orders.length > 0 || tablePayment.buffet) && <div className="guest-payment">
          {tablePayment.buffet && <BuffetCharge buffet={tablePayment.buffet}/>}
          {tablePayment.status === 'PAID' ? <PaymentSuccess/> :
            <div className="list-row">{t("Còn phải thu")} <strong>{currency.format(tablePayment.due)}</strong></div>}
          {tablePayment.status === 'VOID' && <p className="notice">{t("Hóa đơn đã hủy.")}</p>}
          {!tablePayment.status && !tablePayment.requested && (tablePayment.buffet || orders.some(order => ['PLACED', 'ACCEPTED'].includes(order.status))) &&
            <button type="button" className="button" disabled={busy || !!cart.length} onClick={() => void pay(true)}>{t("Yêu cầu tính tiền")}</button>}
          {!tablePayment.status && tablePayment.requested && <p className="notice">{t("Đã yêu cầu tính tiền. Nhân viên sẽ kiểm món và chốt hóa đơn của bàn.")}</p>}
          {tablePayment.status === 'OPEN' && !tablePayment.qrAvailable && <p className="muted">{t("Nhân viên sẽ thu tiền tại bàn.")}</p>}
          {tablePayment.qrAvailable && <button type="button" className="button" disabled={busy} onClick={() => void pay(false)}>{t("Thanh toán QR cho bàn")}</button>}
          {tablePayment.qrAvailable && qr && !qr.paid && qr.billId === tablePayment.billId && (tablePayment.due !== qr.amount ?
            <p className="muted">{t("Số tiền còn lại đã thay đổi. Bấm Thanh toán QR để lấy mã mới.")}</p> :
            Date.parse(qr.expiresAt) > now ? <>
            <img src={qr.qrUrl} alt={t("Mã VietQR thanh toán")} width={220} height={220} referrerPolicy="no-referrer"/>
            <a className="plain" href={qr.qrUrl} target="_blank" rel="noreferrer">{t("Mở ảnh QR để lưu")}</a>
            <dl><dt>{t("Số tiền")}</dt><dd>{currency.format(qr.amount)}</dd>{qr.bankAccount.holder && <><dt>{t("Chủ tài khoản")}</dt><dd>{qr.bankAccount.holder}</dd></>}
              <dt>{t("Mã ngân hàng")}</dt><dd>{qr.bankAccount.bank}</dd><dt>{t("Số tài khoản")}</dt><dd>{qr.bankAccount.account}</dd><dt>{t("Nội dung")}</dt><dd>{qr.reference}</dd></dl>
            <small>{t("Chờ nhà hàng xác nhận. QR hết hạn lúc")} {date(qr.expiresAt)}.</small>
          </> : <p className="muted">{t("Mã QR đã hết hạn. Nếu đã chuyển khoản, hãy báo nhân viên kiểm tra.")}</p>)}
          {payment?.error && <p className="error" role="alert">{payment.error}</p>}
        </div>}
    </dialog>}
    {showCartBar && <button className="button guest-cart-bar" type="button" aria-haspopup="dialog"
      aria-label={t("Mở giỏ hàng · {0} phần", portions)} onClick={() => setCartOpen(true)}>
      <span className="guest-cart-bar-icon"><ShoppingBag size={20} aria-hidden="true"/></span>
      <span className="guest-cart-bar-copy"><strong>{t("Giỏ hàng")}</strong><small>{t("{0} phần", portions)}</small></span>
      {(!buffet || total > 0) && <strong className="guest-cart-bar-total">{currency.format(total)}</strong>}
      <ChevronRight size={18} aria-hidden="true"/>
    </button>}
    {canCheckLocation && locationAllowed && nameAccepted && cartOpen && <BusinessDialog title={t("Giỏ hàng")} className="guest-cart-dialog"
      close={() => setCartOpen(false)} pending={busy}><div className="guest-cart">{cartContents}</div></BusinessDialog>}
    {selected && <DishDetails key={selected.id} product={selected} close={() => setSelectedId(undefined)} disabled={busy || !canChoose || cart.length >= 50} included={included}
      add={line => setCart(items => items.length < 50 ? [...items, line] : items)}/>}
  </div></main>;
}
