'use client';

import { useLanguage } from '@/i18n/language';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BedDouble, CloudDownload, Coffee, Dumbbell, Layers3, LoaderCircle, LogOut, Store, Ticket, Utensils } from 'lucide-react';
import Link from 'next/link';
import { AuthScene } from '@/features/auth/auth-scene';
import { api } from '@/services/api-client';
import type { WorkspaceLayoutProps } from '@/components/workspace';
import { branchNames } from './navigation';
import { BranchLocationFields, readBranchLocation } from './branch-location';
import { DesktopRecovery } from './desktop-recovery';
import { cloudBackupHref } from './cloud-backups';

const models = [
  { mode: 'RETAIL', name: 'Bán lẻ', Icon: Store, description: 'Bán tại quầy, quản lý sản phẩm và tồn kho.' },
  { mode: 'RESTAURANT', name: 'Nhà hàng', Icon: Utensils, description: 'Quản lý bàn, gọi món qua QR và chuyển món xuống bếp.' },
  { mode: 'CAFE', name: 'Quán nước', Icon: Coffee, description: 'Nhận đơn tại bàn, mang về và theo dõi pha chế.' },
  { mode: 'HYBRID', name: 'Kết hợp', Icon: Layers3, description: 'Bán lẻ và phục vụ tại bàn trong cùng chi nhánh.' },
  { mode: 'MEMBERS', name: 'Hội viên', Icon: Dumbbell, description: 'Quản lý gói tập, thẻ bơi và lượt vào.' },
  { mode: 'HOTEL', name: branchNames.HOTEL, Icon: BedDouble, description: 'Quản lý phòng, đặt chỗ, nhận và trả phòng.' },
  { mode: 'TICKETS', name: branchNames.TICKETS, Icon: Ticket, description: 'Bán vé QR và soát vé vào cửa.' },
] as const;
type Model = typeof models[number];
const desktop = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';

type StoreSetupProps = Pick<WorkspaceLayoutProps, 'onLogout' | 'error'> & {
  onCreate: (id: string, branchId: string, demo?: boolean) => void; onBack?: () => void;
};

export function StoreSetup(props: StoreSetupProps) {
  if (desktop && !props.onBack) {
    return <DesktopRecovery onLogout={props.onLogout}><StoreSetupForm {...props}/></DesktopRecovery>;
  }
  return <StoreSetupForm {...props}/>;
}

function StoreSetupForm({ onLogout, error, onCreate, onBack }: StoreSetupProps) {
  const { t } = useLanguage();
  const [model, setModel] = useState<Model>();
  const lastChosen = useRef<Model['mode']>(undefined);
  const modelButtons = useRef<Partial<Record<Model['mode'], HTMLButtonElement>>>({});
  useEffect(() => {
    if (!model && lastChosen.current) modelButtons.current[lastChosen.current]?.focus();
  }, [model]);
  return <AuthScene interactive size={model ? 'medium' : 'wide'} step={model ? 'registration' : 'models'} back={!model && !!lastChosen.current}
    focusTitle={!!model} title={t(model ? "Tạo cửa hàng" : "Chọn mô hình quản lý")}
    description={t(model?.name ?? "Chọn mô hình phù hợp với cách cửa hàng của bạn hoạt động.")}
    headerAction={<button className="plain access-logout" type="button" onClick={onLogout}>
      <LogOut size={17} aria-hidden="true"/> {t("Đăng xuất")}</button>}>
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    {desktop && !onBack && <Link className="plain setup-back" href={cloudBackupHref}>
      <CloudDownload size={17} aria-hidden="true"/> {t('Tải dữ liệu từ cloud')}</Link>}
    {model ? <StoreRegistration model={model} onBack={() => setModel(undefined)} onCreate={onCreate}/> : <>
      {onBack && <button type="button" className="plain setup-back" onClick={onBack}>
        <ArrowLeft size={17} aria-hidden="true"/> {t("Về cửa hàng")}</button>}
      <div className="setup-models">{models.map(item => <button type="button" className="card setup-model" key={item.mode}
        ref={element => { if (element) modelButtons.current[item.mode] = element; else delete modelButtons.current[item.mode]; }}
        data-theme={item.mode === 'MEMBERS' ? 'GYM' : item.mode} onClick={() => { lastChosen.current = item.mode; setModel(item); }}>
        <span className="setup-icon"><item.Icon size={26} aria-hidden="true"/></span>
        <span className="setup-model-copy"><strong>{t(item.name)}</strong><small>{t(item.description)}</small></span>
        <span className="setup-model-arrow"><ArrowRight size={19} aria-hidden="true"/></span>
      </button>)}</div>
    </>}
  </AuthScene>;
}

function StoreRegistration({ model, onBack, onCreate }: { model: Model; onBack: () => void; onCreate: StoreSetupProps['onCreate'] }) {
  const { t } = useLanguage();
  const client = useQueryClient();
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [facility, setFacility] = useState<'GYM' | 'POOL'>('GYM');
  const mode = model.mode === 'MEMBERS' ? facility : model.mode;

  async function tryDemo() {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true); setError('');
    try {
      const store = await api<{ tenantId: string; branchId: string }>('/tenants/demo', 'POST', { mode });
      await client.invalidateQueries({ queryKey: ['tenants'] });
      onCreate(store.tenantId, store.branchId, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa mở được cửa hàng mẫu.');
    } finally { submitting.current = false; setSaving(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || locating) return;
    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setSaving(true); setError('');
    try {
      const store = await api<{ id: string; branches: { id: string }[] }>('/tenants', 'POST', {
        name: data.get('tenant'), branch: { name: data.get('branch'), mode, location: readBranchLocation(data, desktop) },
      });
      await client.invalidateQueries({ queryKey: ['tenants'] });
      onCreate(store.id, store.branches[0].id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa tạo được cửa hàng.');
    } finally { submitting.current = false; setSaving(false); }
  }

  return <>
    <button type="button" className="plain setup-back" onClick={onBack} disabled={saving}><ArrowLeft size={17} aria-hidden="true"/> {t("Chọn mô hình khác")}</button>
    {model.mode === 'MEMBERS' && <label className="access-field setup-facility">{t("Loại cơ sở")}
      <select value={facility} disabled={saving} onChange={event => setFacility(event.target.value === 'POOL' ? 'POOL' : 'GYM')}>
        <option value="GYM">{t(branchNames.GYM)}</option><option value="POOL">{t(branchNames.POOL)}</option>
      </select></label>}
    <div className="card setup-demo-option"><div><strong>{t('Dùng thử với cửa hàng mẫu')}</strong>
      <p className="muted">{t('Có sẵn dữ liệu mẫu để thử các thao tác theo mô hình đã chọn.')}</p></div>
      <button type="button" className="plain" disabled={saving} onClick={() => void tryDemo()}>{t('Mở cửa hàng mẫu')} <ArrowRight size={16} aria-hidden="true"/></button>
    </div>
    <form className="access-form" onSubmit={submit}>
      <fieldset disabled={saving} aria-busy={saving}>
        <div className="columns">
          <label className="access-field">{t("Tên cửa hàng")}<input name="tenant" autoComplete="organization" required maxLength={120}/></label>
          <label className="access-field">{t("Tên chi nhánh")}<input name="branch" defaultValue={t("Chi nhánh chính")} required maxLength={120}/></label>
        </div>
        <BranchLocationFields onLocating={setLocating} required={!desktop}/>
      </fieldset>
      {error && <p className="error" role="alert">{t(error)}</p>}
      <button className="button access-submit" disabled={saving || locating}>{t(saving ? "Đang xử lý…" : "Tạo cửa hàng miễn phí")}
        {saving ? <LoaderCircle className="access-spinner" size={18} aria-hidden="true"/> : <ArrowRight size={18} aria-hidden="true"/>}
      </button>
    </form>
  </>;
}
