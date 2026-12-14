'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Building2, Check, CloudDownload, LogOut } from 'lucide-react';
import Link from 'next/link';
import { State } from '@/components/business-ui';
import type { BranchSelection } from '@/components/workspace';
import { AuthScene } from '@/features/auth/auth-scene';
import { useLanguage } from '@/i18n/language';
import { api, ApiError } from '@/services/api-client';
import { workspaceBranches } from '@/services/workspace-start';
import type { Membership } from '@/types/business';
import { branchIcons, branchNames, roleNames } from './navigation';
import { cloudBackupHref } from './cloud-backups';

const desktop = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';

export function ChooseBranch({ businesses, accountLabel, error, fromLogin, selectedBranch, onLogout, onSelected, onSwitch, onPasswordRequired, onCreate }: {
  businesses: Membership[];
  accountLabel: string;
  error: string;
  fromLogin: boolean;
  selectedBranch?: BranchSelection;
  onLogout: () => void;
  onSelected: (scope: BranchSelection) => void;
  onSwitch?: (scope: BranchSelection) => void;
  onPasswordRequired: (scope: BranchSelection) => void;
  onCreate?: () => void;
}) {
  const { t } = useLanguage();
  const [businessId, setBusinessId] = useState(selectedBranch?.tenantId ?? businesses[0].tenant.id);
  const [pendingBranch, setPendingBranch] = useState('');
  const [selectionError, setSelectionError] = useState('');
  const submitting = useRef(false);
  const business = businesses.find(item => item.tenant.id === businessId) ?? businesses[0];
  const tenantId = business.tenant.id;
  const branches = useQuery(workspaceBranches(tenantId));

  function chooseBusiness(id: string) {
    setBusinessId(id);
    setSelectionError('');
  }

  async function enterBranch(branchId: string) {
    if (onSwitch) { onSwitch({ tenantId, branchId }); return; }
    if (submitting.current) return;
    submitting.current = true;
    setPendingBranch(branchId);
    setSelectionError('');
    try {
      const scope = await api<BranchSelection>('/auth/branch-access', 'POST', { tenantId, branchId });
      onSelected(scope);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'BRANCH_PASSWORD_REQUIRED') onPasswordRequired({ tenantId, branchId });
      else setSelectionError(cause instanceof Error ? cause.message : 'Chưa xác nhận được quyền vào chi nhánh.');
    } finally {
      submitting.current = false;
      setPendingBranch('');
    }
  }

  return <AuthScene interactive size="wide" arrival={fromLogin} focusTitle={fromLogin}
    title={t("Chọn cửa hàng hoặc chi nhánh")} description={t("Chọn nơi bạn muốn làm việc trong phiên này.")}
    headerAction={<button className="plain access-logout" type="button" onClick={onLogout} disabled={!!pendingBranch}>
      <LogOut size={17} aria-hidden="true"/> {t("Đăng xuất")}</button>}
    titleAside={<p className="access-account"><small>{t("Tài khoản đang đăng nhập")}</small><bdi>{accountLabel}</bdi></p>}>
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    {desktop && <Link className="plain setup-back" href={cloudBackupHref}>
      <CloudDownload size={17} aria-hidden="true"/> {t('Sao lưu đám mây')}</Link>}
    <div className="branch-selection">
      <section className="card branch-selection-businesses" aria-labelledby="branch-selection-businesses">
        <h2 id="branch-selection-businesses">{t("Cửa hàng")}</h2>
        <div className="branch-selection-business-list">
          {businesses.map(item => <button key={item.tenant.id} type="button" aria-pressed={item.tenant.id === tenantId}
            disabled={!!pendingBranch} onClick={() => chooseBusiness(item.tenant.id)}>
            <span className="branch-selection-business-icon"><Building2 size={18} aria-hidden="true"/></span>
            <span><strong>{item.tenant.name}</strong><small>{t(roleNames[item.role])}</small></span>
            <Check className="branch-selection-check" size={15} aria-hidden="true"/>
          </button>)}
        </div>
        <div className="branch-selection-mobile-picker">
          <select value={tenantId} aria-labelledby="branch-selection-businesses" disabled={!!pendingBranch}
            onChange={event => chooseBusiness(event.target.value)}>
            {businesses.map(item => <option key={item.tenant.id} value={item.tenant.id}>{item.tenant.name}</option>)}
          </select>
          <small>{t(roleNames[business.role])}</small>
        </div>
        {onCreate && <button type="button" className="plain" disabled={!!pendingBranch} onClick={onCreate}>{t('Tạo cửa hàng hoặc dùng mẫu')}</button>}
      </section>
      <section className="card branch-selection-destinations" aria-labelledby="branch-selection-branches">
        <header><h2 id="branch-selection-branches">{t("Chi nhánh")}</h2><p aria-live="polite">{business.tenant.name}</p></header>
        <State query={branches}/>
        {branches.isError && <button className="plain" type="button" onClick={() => void branches.refetch()}>{t("Thử lại")}</button>}
        {branches.isSuccess && !branches.data.length && <p className="notice">{t("Tài khoản này chưa được cấp quyền vào chi nhánh của cửa hàng.")}</p>}
        {selectionError && <p className="error" role="alert">{t(selectionError)}</p>}
        <div className="branch-selection-branches">{branches.data?.map(branch => {
          const Icon = branchIcons[branch.mode];
          return <button className="card branch-selection-entry" key={branch.id} type="button" data-theme={branch.mode}
            disabled={!!pendingBranch} aria-busy={pendingBranch === branch.id} onClick={() => void enterBranch(branch.id)}>
            <span className="setup-icon"><Icon size={22} aria-hidden="true"/></span>
            <span><strong>{branch.name}</strong><small>{t(pendingBranch === branch.id ? "Đang xác nhận…" : branchNames[branch.mode])}</small></span>
            <ArrowRight className="branch-selection-arrow" size={19} aria-hidden="true"/>
          </button>;
        })}</div>
      </section>
    </div>
  </AuthScene>;
}
