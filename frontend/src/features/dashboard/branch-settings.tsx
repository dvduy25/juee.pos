'use client';

import { useLanguage } from '@/i18n/language';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Plus, Store } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { api } from '@/services/api-client';
import { usesTables, type Branch, type Membership } from '@/types/business';
import { branchNames } from './navigation';
import { BranchLocationFields, readBranchLocation } from './branch-location';
import { VnpaySettings } from './vnpay-settings';

export function BranchSettings({ member, branches, onCreate, embedded = false }: {
  member: Membership; branches: Branch[]; onCreate?: () => void; embedded?: boolean;
}) {
  const { t } = useLanguage();
  const tenantId = member.tenant.id;
  const notifications = useQuery({ queryKey: ['notifications', tenantId], enabled: !embedded,
    queryFn: () => api<{ id: string; title: string; body: string }[]>(`/tenants/${tenantId}/notifications`) });
  return <>
    {!embedded && <div className="desk-page-title"><h1>{t("Cửa hàng và chi nhánh")}</h1>
      {member.role === 'OWNER' && onCreate && <button className="button" onClick={onCreate}><Plus size={17}/> {t("Tạo cửa hàng")}</button>}
    </div>}
    <div className={embedded ? 'branch-settings' : 'columns branch-settings'}>
      <section className="card"><h2><Store size={20}/> {t("Chi nhánh của")} {member.tenant.name}</h2>
        {!branches.length && <p className="muted">{t("Bạn chưa được cấp chi nhánh.")}</p>}
        <BranchManagement key={tenantId} tenantId={tenantId} membership={member} branches={branches}/>
      </section>
      {!embedded && <section className="card"><h2>{t("Thông báo hệ thống")}</h2>
        {notifications.isLoading && <div className="skeleton"/>}
        {notifications.error && <p className="error" role="alert">{notifications.error.message}</p>}
        {notifications.isSuccess && !notifications.data.length && <p className="muted">{t("Chưa có thông báo.")}</p>}
        {notifications.data?.map(item => <div className="list-row" key={item.id}><div><strong>{item.title}</strong><p>{item.body}</p></div></div>)}
      </section>}
    </div>
  </>;
}

function BranchManagement({ tenantId, membership, branches }: { tenantId: string; membership: Membership; branches: Branch[] }) {
  const desktop = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';
  const { t } = useLanguage();
  const client = useQueryClient();
  const [action, setAction] = useState<{ type: 'rename' | 'create' } | { type: 'edit' | 'pin'; branch: Branch }>();
  const [pending, setPending] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [savedPin, setSavedPin] = useState('');
  const [vnpay, setVnpay] = useState<Branch>();
  const owner = membership.role === 'OWNER';
  const canEdit = owner || membership.role === 'MANAGER';
  const root = `/tenants/${tenantId}`;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || pending || locating) return;
    const form = new FormData(event.currentTarget);
    const name = form.get('name');
    const mode = form.get('mode');
    setPending(true);
    setError('');
    try {
      const hasBank = Boolean(form.get('bank') || form.get('account') || form.get('holder'));
      const bankAccount = owner && hasBank ? { bank: form.get('bank'), account: form.get('account'), holder: form.get('holder') } :
        owner && action.type === 'edit' && action.branch.bankAccount?.bank ? null : undefined;
      if (action.type === 'pin') {
        const location = readBranchLocation(form);
        await api(`${root}/branches/${action.branch.id}`, 'PATCH', { location });
        await client.invalidateQueries({ queryKey: ['branches', tenantId] });
        setSavedPin(action.branch.name);
      } else if (action.type === 'rename') {
        await api(root, 'PATCH', { name });
        await client.invalidateQueries({ queryKey: ['tenants'] });
      } else {
        if (action.type === 'edit') await api(`${root}/branches/${action.branch.id}`, 'PATCH', { name, mode, bankAccount });
        else await api(`${root}/branches`, 'POST', { name, mode, bankAccount, location: readBranchLocation(form, desktop) });
        await client.invalidateQueries({ queryKey: ['branches', tenantId] });
      }
      setAction(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể lưu thay đổi.');
    } finally {
      setPending(false);
    }
  }

  const editing = action?.type === 'edit' ? action.branch : undefined;
  return <>
    {savedPin && <p className="success" role="status">{t('Đã lưu vị trí cho {0}.', savedPin)}</p>}
    {branches.map(branch => <div className="list-row" key={branch.id}>
      <div><strong>{branch.name}</strong>{usesTables(branch.mode) && <small>{branch.location ?
        t("Phạm vi gọi món QR {0} m", branch.location.radiusMeters) : t("Chưa ghim vị trí gọi món QR")}</small>}</div>
      <div className="actions"><span className="badge">{t(branchNames[branch.mode])}</span>
        {owner && <button type="button" className="plain" disabled={pending} onClick={() => { setError(''); setSavedPin(''); setAction({ type: 'pin', branch }); }}>
          <MapPin size={16} aria-hidden="true"/> {t('Ghim vị trí')}</button>}
        {owner && <button type="button" className="plain" onClick={() => setVnpay(branch)}>VNPAY</button>}
        {canEdit && <button className="plain" disabled={pending} onClick={() => { setError(''); setAction({ type: 'edit', branch }); }}>{t("Chỉnh sửa")}</button>}</div>
    </div>)}
    {owner && <div className="actions">
      <button className="plain" disabled={pending} onClick={() => { setError(''); setAction({ type: 'create' }); }}>{t("Thêm chi nhánh")}</button>
      <button className="plain" disabled={pending} onClick={() => { setError(''); setAction({ type: 'rename' }); }}>{t("Đổi tên doanh nghiệp")}</button>
    </div>}
    {action?.type === 'pin' && <BusinessDialog key={action.branch.id} title={t('Ghim vị trí · {0}', action.branch.name)}
      close={() => setAction(undefined)} pending={pending || locating}>
      <form onSubmit={save}>
        <fieldset disabled={pending}><BranchLocationFields location={action.branch.location} onLocating={setLocating}/></fieldset>
        {error && <p className="error" role="alert">{t(error)}</p>}
        <div className="actions"><button className="button" disabled={pending || locating}>{t(pending ? 'Đang lưu…' : 'Lưu vị trí')}</button></div>
      </form>
    </BusinessDialog>}
    {action && action.type !== 'pin' && <form className="section-title" key={editing?.id ?? action.type} onSubmit={save}>
      <label>{action.type === 'rename' ? t("Tên doanh nghiệp") : t("Tên chi nhánh")}<input name="name" maxLength={120} required
        defaultValue={action.type === 'rename' ? membership.tenant.name : editing?.name}/></label>
      {action.type !== 'rename' && <label>{t("Mô hình")}<select name="mode" defaultValue={editing?.mode ?? 'RETAIL'}>
        {Object.entries(branchNames).map(([mode, name]) => <option key={mode} value={mode}>{name}</option>)}
      </select></label>}
      {owner && action.type === 'create' && <BranchLocationFields onLocating={setLocating} required={!desktop}/>}
      {owner && action.type !== 'rename' && <fieldset><legend>{t("Thông tin nhận chuyển khoản")}</legend>
        <label>{t("Mã BIN ngân hàng (6 số)")}<input name="bank" inputMode="numeric" pattern="[0-9]{6}" defaultValue={editing?.bankAccount?.bank}/></label>
        <label>{t("Số tài khoản")}<input name="account" inputMode="numeric" pattern="[0-9]{4,30}" defaultValue={editing?.bankAccount?.account}/></label>
        <label>{t("Tên chủ tài khoản")}<input name="holder" maxLength={120} defaultValue={editing?.bankAccount?.holder}/></label>
      </fieldset>}
      {error && <p className="error" role="alert">{t(error)}</p>}
      <div className="actions"><button className="button" disabled={pending || locating}>{pending ? t("Đang lưu…") : t("Lưu")}</button>
        <button type="button" className="plain" disabled={pending || locating} onClick={() => setAction(undefined)}>{t("Hủy")}</button></div>
    </form>}
    {owner && vnpay && <VnpaySettings key={vnpay.id} path={`${root}/branches/${vnpay.id}/vnpay`} branch={vnpay.name} close={() => setVnpay(undefined)}/>}
  </>;
}
