'use client';

import { useLanguage } from '@/i18n/language';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { redirect, usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useTransition, type ComponentType, type ReactNode } from 'react';
import { ArrowLeft, Building2, ChevronDown, Store, Utensils } from 'lucide-react';
import { workspaceBranches, workspaceTenants } from '@/services/workspace-start';
import { PageLoading } from '@/components/page-loading';
import { Workspace, type BranchSelection, type WorkspaceLayoutProps } from '@/components/workspace';
import { BusinessContext, useBusiness, type CompanySelection } from '@/hooks/use-business';
import type { Branch, Membership, WorkspaceMode } from '@/types/business';
import { subscriptionActive, usesMemberships, usesTables } from '@/types/business';
import { maskAccountContact } from '@/lib/format';
import { RetailHome, RestaurantHome } from './branch-home';
import { BranchLayout, CompanyLayout } from './branch-layouts';
import { branchNames, canView, cloudBackupHref, counterSections, dashboardHref, managementHref, managementTabs, menus, modesFor, navigation, sectionTitle, type Section } from './navigation';
import { WorkModeControl } from './work-mode';
import { BranchAccessDialog } from './branch-access';
import { ChooseBranch } from './choose-branch';
import { useCustomerActivity } from './customer-activity';
import { AuthScene } from '@/features/auth/auth-scene';
import { MobileShortcuts } from './mobile-shortcuts';
import { CounterSync } from './retail-sync';

const desktop = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';
const sectionLoading = () => <PageLoading/>;
const PaymentDesk = dynamic(() => import('./payment-desk').then(module => module.PaymentDesk), { loading: sectionLoading });
const AccountSecurity = dynamic(() => import('./security').then(module => module.AccountSecurity), { loading: sectionLoading });
const BranchSettings = dynamic(() => import('./branch-settings').then(module => module.BranchSettings), { loading: sectionLoading });
const CloudBackups = dynamic(() => import('./cloud-backups').then(module => module.CloudBackups), { loading: sectionLoading });
const StoreSetup = dynamic(() => import('./store-setup').then(module => module.StoreSetup), { loading: sectionLoading });
const StoreSubscription = dynamic(() => import('./store-subscription').then(module => module.StoreSubscription), { loading: sectionLoading });
const MemberCheckIn = dynamic(() => import('./members').then(module => module.MemberCheckIn), { loading: sectionLoading });

const views: Partial<Record<Section, ComponentType>> = {
  pos: dynamic(() => import('./catalog').then(module => module.Pos), { loading: sectionLoading }),
  takeaway: dynamic(() => import('./catalog').then(module => module.Takeaway), { loading: sectionLoading }),
  'menu-photos': dynamic(() => import('./menu-photos').then(module => module.MenuPhotosDesk), { loading: sectionLoading }),
  orders: dynamic(() => import('./sales').then(module => module.Orders), { loading: sectionLoading }),
  tables: dynamic(() => import('./sales').then(module => module.Tables), { loading: sectionLoading }),
  kitchen: dynamic(() => import('./sales').then(module => module.Kitchen), { loading: sectionLoading }),
  'table-bookings': dynamic(() => import('./table-bookings').then(module => module.TableBookings), { loading: sectionLoading }),
  payments: PaymentDesk,
  members: dynamic(() => import('./members').then(module => module.MemberDirectory), { loading: sectionLoading }),
  'member-visits': dynamic(() => import('./members').then(module => module.MemberVisits), { loading: sectionLoading }),
  'member-classes': dynamic(() => import('./member-classes').then(module => module.MemberClasses), { loading: sectionLoading }),
  'hotel-rooms': dynamic(() => import('./hotel').then(module => module.HotelRooms), { loading: sectionLoading }),
  'hotel-bookings': dynamic(() => import('./hotel').then(module => module.HotelBookings), { loading: sectionLoading }),
  'hotel-calendar': dynamic(() => import('./hotel').then(module => module.HotelCalendar), { loading: sectionLoading }),
  'ticket-sales': dynamic(() => import('./tickets').then(module => module.TicketSales), { loading: sectionLoading }),
  'ticket-admissions': dynamic(() => import('./tickets').then(module => module.TicketAdmissions), { loading: sectionLoading }),
  'staff-attendance': dynamic(() => import('@/features/company/staff-work').then(module => module.StaffWorkspace), { loading: sectionLoading }),
  today: dynamic(() => import('./daily-work').then(module => module.DailyWork), { loading: sectionLoading }),
  shifts: dynamic(() => import('./register-shifts').then(module => module.RegisterShifts), { loading: sectionLoading }),
};
function employeeSections(mode: WorkspaceMode): Section[] {
  const counter: Section[] = [...counterSections, 'table-bookings', 'staff-attendance', 'today', 'shifts'];
  if (usesMemberships(mode)) return ['overview', 'members', 'member-classes', 'member-visits', ...counter];
  if (mode === 'HOTEL') return ['overview', 'hotel-rooms', 'hotel-bookings', 'hotel-calendar', ...counter];
  if (mode === 'TICKETS') return ['overview', 'ticket-sales', 'ticket-admissions', ...counter];
  return usesTables(mode) ? ['tables', 'table-bookings', 'pos', 'menu-photos', 'takeaway', 'kitchen', 'payments', 'staff-attendance', 'today', 'shifts'] : counter;
}

function employeeDescription(mode: WorkspaceMode) {
  if (usesMemberships(mode)) return 'Nhân viên có thể thêm hội viên, check-in và bán hàng hóa tại chi nhánh đang chọn.';
  if (mode === 'HOTEL') return 'Nhân viên có thể đặt phòng, nhận phòng thu tiền trả phòng và bán hàng hóa tại chi nhánh đang chọn.';
  if (mode === 'TICKETS') return 'Nhân viên có thể bán vé, soát vé và bán hàng hóa tại chi nhánh đang chọn.';
  return 'Nhân viên có thể nhận đơn và thu tiền tại chi nhánh đang chọn.';
}

export function BusinessWorkspace({ children }: { children: ReactNode }) {
  return <Workspace layout={BusinessLayout}>{children}</Workspace>;
}

function BusinessLayout(props: WorkspaceLayoutProps) {
  const { t } = useLanguage();
  const pathname = usePathname();
  const router = useRouter();
  const companySecurity = pathname === '/dashboard/company/security';
  const personalSecurity = pathname === '/dashboard/security';
  const security = companySecurity || personalSecurity;
  const company = pathname === '/dashboard/company' || companySecurity;
  const staffMode = !!props.user.staffMode;
  const cloudBackupPage = desktop && pathname === cloudBackupHref;
  const selectedScope = props.user.staffMode ?? props.user.selectedBranch;
  const explicitChooser = pathname === '/dashboard/choose-branch' && !staffMode;
  const [switching, startSwitch] = useTransition();
  const [creating, setCreating] = useState(false);
  const [preferred, setPreferred] = useState<'RETAIL' | 'RESTAURANT'>();
  const [branchChange, setBranchChange] = useState<{ member: Membership; branchId?: string; destination?: string; firstBranch: boolean }>();
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem('juee-hybrid-mode'); } catch { /* The workspace can run without persisted preferences. */ }
    setPreferred(saved === 'RESTAURANT' ? 'RESTAURANT' : 'RETAIL');
  }, []);
  const tenants = useQuery({ ...workspaceTenants(props.user.staffMode?.branchId), refetchInterval: 15000 });
  const manageable = tenants.data?.filter(item => item.role === 'OWNER' || item.role === 'MANAGER') ?? [];
  const choosing = !security && !creating && (explicitChooser || !selectedScope) && manageable.length > 0;
  const selectable = company ? manageable : tenants.data;
  const member = selectedScope && !companySecurity ? selectable?.find(item => item.tenant.id === selectedScope.tenantId) :
    selectable?.find(item => item.tenant.id === selectedScope?.tenantId) ?? selectable?.[0];
  const tenantId = member?.tenant.id;
  const branches = useQuery({ ...workspaceBranches(tenantId, staffMode), enabled: !!tenantId && !personalSecurity && !choosing && !cloudBackupPage, refetchInterval: 15000 });
  const branch = selectedScope ? branches.data?.find(item => item.id === selectedScope.branchId) : branches.data?.[0];
  const requested = pathname.split('/')[2] || (branch?.mode === 'HOTEL' ? 'hotel-rooms' : branch?.mode === 'TICKETS' ? 'ticket-sales' : 'overview');
  const section = Object.hasOwn(navigation, requested) ? requested as Section : undefined;
  const supported = section ? modesFor(section).filter(item => item === 'RETAIL' || item === 'RESTAURANT') : [];
  const directMode = supported.length === 1 ? supported[0] : undefined;
  const mode = branch?.mode === 'HYBRID' ? directMode ?? preferred : branch?.mode;
  const active = subscriptionActive(member?.subscription);
  const bookingRoot = tenantId && branch ? `/tenants/${tenantId}/branches/${branch.id}` : '';
  const activityView = member?.role === 'KITCHEN' ? 'kitchen' : 'service';
  const canReceiveActivity = !!(member && mode && (activityView === 'kitchen' ? usesTables(mode) : canView('table-bookings', member.role, mode)));
  const activity = useCustomerActivity(bookingRoot, activityView, !security && active && !!bookingRoot && canReceiveActivity);
  const error = tenants.error ?? (!security && !choosing ? branches.error : null);
  const loading = tenants.isPending || (!security && !choosing && !!tenantId && branches.isPending) ||
    (branch?.mode === 'HYBRID' && !mode);
  if (cloudBackupPage) {
    if (staffMode) redirect('/dashboard');
    return <AuthScene size="medium" title={t('Sao lưu đám mây')} focusTitle>
      <Link className="plain setup-back" href="/dashboard"><ArrowLeft size={17} aria-hidden="true"/> {t('Quay lại')}</Link>
      <CloudBackups showTitle={false}/>
    </AuthScene>;
  }
  if (switching || (loading && !error)) return <PageLoading fullPage dark={props.dark}/>;

  const allowedSections = mode ? employeeSections(mode) : [];
  const visibleSections = mode && member ? menus[mode].flatMap(group => group.sections).filter(key => canView(key, member.role, mode) &&
    (!staffMode || allowedSections.includes(key))) : [];
  const accountLabel = maskAccountContact(props.user);

  function chooseHybridMode(hybridMode: 'RETAIL' | 'RESTAURANT', navigateHome = false) {
    try { localStorage.setItem('juee-hybrid-mode', hybridMode); } catch { /* The selected mode still applies for this session. */ }
    if (navigateHome && !company) {
      startSwitch(() => { setPreferred(hybridMode); router.push('/dashboard'); });
    } else setPreferred(hybridMode);
  }

  function requestBranchChange(id: string, branchId?: string, destination?: string) {
    const next = selectable?.find(item => item.tenant.id === id);
    if (!next || staffMode) return;
    if (selectedScope?.tenantId === id && (!branchId || selectedScope.branchId === branchId)) {
      if (destination) router.push(destination);
      return;
    }
    setBranchChange({ member: next, branchId, destination, firstBranch: !selectedScope });
  }

  function changeBranch(scope: BranchSelection, destination?: string) {
    setBranchChange(undefined);
    startSwitch(() => {
      props.onBranchChange(scope);
      if (destination) router.push(destination);
      else if (!company) router.push('/dashboard');
    });
  }

  function selectFirstBranch(scope: BranchSelection) {
    setBranchChange(undefined);
    startSwitch(() => {
      props.onBranchChange(scope);
      if (explicitChooser) router.replace('/dashboard');
    });
  }

  const branchDialog = branchChange && <BranchAccessDialog member={branchChange.member} requestedBranch={branchChange.branchId} firstBranch={branchChange.firstBranch}
    accountLabel={accountLabel} hasPassword={props.user.hasPassword !== false} close={() => setBranchChange(undefined)}
    changeAccount={() => { setBranchChange(undefined); props.onLogout(); }}
    onConfirmed={branchChange.firstBranch ? selectFirstBranch : scope => changeBranch(scope, branchChange.destination)}/>;

  if (choosing && !error) return <>
    <ChooseBranch businesses={manageable} accountLabel={accountLabel} error={props.error} fromLogin={props.fromLogin}
      selectedBranch={selectedScope} onLogout={props.onLogout} onSelected={selectFirstBranch} onCreate={() => setCreating(true)}
      onPasswordRequired={scope => requestBranchChange(scope.tenantId, scope.branchId)} onSwitch={selectedScope && (scope => {
        if (scope.tenantId === selectedScope.tenantId && scope.branchId === selectedScope.branchId) router.replace('/dashboard');
        else requestBranchChange(scope.tenantId, scope.branchId, '/dashboard');
      })}/>
    {branchDialog}
  </>;

  function availableBusinesses() {
    return selectable?.filter(item => item.role === 'OWNER' || item.role === 'MANAGER').map(item =>
      <button className="plain" type="button" key={item.tenant.id} onClick={() => requestBranchChange(item.tenant.id)}>{item.tenant.name}</button>);
  }

  const nav = mode && branch && member && active ? menus[mode].map(group => {
    const visible = group.sections.filter(key => visibleSections.includes(key));
    if (!visible.length) return null;
    return <div className="desk-nav-group" key={group.label}>
      <p>{t(group.label)}</p><div>{visible.map(key => {
        const Icon = navigation[key].icon;
        const title = sectionTitle(key, mode);
        const pending = key === 'table-bookings' ? activity.pendingBookings : 0;
        return <Link key={key} href={dashboardHref(key)} title={t(title)}
          className={key === 'table-bookings' ? 'table-bookings-nav' : undefined}
          aria-label={pending > 0 ? t("{0} · {1} yêu cầu đang chờ", t(title), pending) : undefined}
          aria-current={section === key ? 'page' : undefined}
          onClick={() => {
            if ((mode === 'RETAIL' || mode === 'RESTAURANT') && branch.mode === 'HYBRID' && mode !== preferred) chooseHybridMode(mode);
          }}><Icon size={18}/><span>{t(title)}</span>{pending > 0 && <i className="table-booking-dot" aria-hidden="true"/>}</Link>;
      })}</div>
    </div>;
  }) : !staffMode && member && canView('subscription', member.role) ?
    <div className="desk-nav-group"><div><Link href={managementHref('subscription')}><Store size={18}/> <span>{t("Gói dịch vụ")}</span></Link></div></div> : null;

  const picker = !security && member && !staffMode && <div className="branch-picker-selects">
    <label><Building2 size={14} aria-hidden="true"/><span>{t("Doanh nghiệp")}</span>
      <select value={member.tenant.id} onChange={event => requestBranchChange(event.target.value)}>
        {selectable?.map(item => <option key={item.tenant.id} value={item.tenant.id}>{item.tenant.name}</option>)}
      </select>
      <ChevronDown className="branch-picker-arrow" size={14} aria-hidden="true"/>
    </label>
    {!!branches.data?.length && <label><Store size={14} aria-hidden="true"/><span>{t("Chi nhánh")}</span>
      <select value={branch?.id ?? ''} onChange={event => requestBranchChange(member.tenant.id, event.target.value)}>
        {!branch && <option value="" disabled>{t("Chọn chi nhánh")}</option>}
        {branches.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <ChevronDown className="branch-picker-arrow" size={14} aria-hidden="true"/>
    </label>}
  </div>;
  const modePicker = !security && !company && branch?.mode === 'HYBRID' && active && <div className="mode-switch" aria-label={t("Mô hình bán hàng")}>
    {(['RETAIL', 'RESTAURANT'] as const).map(item => {
      const Icon = item === 'RETAIL' ? Store : Utensils;
      return <button key={item} type="button" aria-pressed={mode === item} onClick={() => chooseHybridMode(item, true)}>
        <Icon size={17}/>{t(branchNames[item])}
      </button>;
    })}
  </div>;

  const Layout = company ? CompanyLayout : BranchLayout;
  const canSwitch = !props.user.counterOnly && (staffMode || (active && branch && (member?.role === 'OWNER' || member?.role === 'MANAGER')));
  const accountSecurityHref = staffMode || security ? undefined : !member ? '/dashboard/security' :
    member.role === 'MANAGER' || !active ? '/dashboard/company/security' : undefined;
  if (props.user.counterOnly && company) redirect('/dashboard');
  if (company && !error && (staffMode || !member)) return <CompanyLayout {...props} mode={mode} picker={null} navigation={null}>
    <section className="card desk-empty"><h1>{t("Quản lý doanh nghiệp")}</h1>
      <p>{t("Hãy dùng tài khoản chủ doanh nghiệp hoặc tài khoản quản lý được giao chi nhánh.")}</p>
      <div className="actions business-filters">
        <Link className="button" href="/dashboard">{t("Về chi nhánh")}</Link>
        {!staffMode && availableBusinesses()}
        <button className="plain" type="button" onClick={props.onLogout}>{t("Đổi tài khoản")}</button>
      </div>
    </section>
    {branchDialog}
  </CompanyLayout>;
  if (personalSecurity && !error) {
    if (staffMode) redirect('/dashboard');
    if (member && canView('company', member.role)) redirect('/dashboard/company/security');
    return <Layout {...props} mode={mode} tenant={member?.tenant.name} role={member?.role} picker={null} navigation={nav}>
      <div className="desk-page-title">
        <div className="desk-crumb"><Link href="/dashboard">{t("Về chi nhánh")}</Link></div>
        <h1>{t("Bảo mật tài khoản cá nhân")}</h1>
      </div>
      <AccountSecurity/>
    </Layout>;
  }
  if (!staffMode && !error && ((!member && !selectedScope) || creating)) return <StoreSetup {...props}
    onBack={(member || manageable.length > 0) ? () => setCreating(false) : undefined}
    onCreate={(tenantId, branchId, demo) => { changeBranch({ tenantId, branchId }, demo ? '/dashboard' : undefined); setCreating(false); }}/>;
  return <Layout {...props} mode={mode} tenant={member?.tenant.name} branch={branch?.name} role={member?.role} picker={picker} modePicker={modePicker} navigation={nav}
    quickActions={!company && !security && active && mode && branch && !!visibleSections.length &&
      <MobileShortcuts key={`${props.user.id}:${branch.id}:${mode}`} preference={`${props.user.id}:${branch.id}:${mode}`} mode={mode}
        available={visibleSections.filter(section => section !== 'company')}/>}
    branchMode={branch?.mode} active={active} onCreateBusiness={company && member?.role === 'OWNER' && active && branch ? () => setCreating(true) : undefined}
    accountSecurityHref={accountSecurityHref} alertControl={activity.control} activityNotice={activity.notice}
    workMode={!company && mode && canSwitch && <WorkModeControl key={String(staffMode)} staffMode={staffMode} tenantId={tenantId} branchId={branch?.id}
      description={employeeDescription(mode)} hasPassword={props.user.hasPassword !== false}
      onChange={scope => startSwitch(() => {
        props.onWorkModeChange(scope);
        router.replace(scope && !allowedSections.includes('overview') ? dashboardHref(allowedSections[0]) : '/dashboard');
      })}/> }>
    {error && <p className="error" role="alert">{t(error.message)}</p>}
    {!security && member?.tenant.demoMode && <div className="card demo-workspace-notice">
      <div><strong>{t('Cửa hàng mẫu')}</strong><small>{t('Dữ liệu dùng thử được lưu riêng khỏi cửa hàng thật.')}</small></div>
      {!staffMode && <button type="button" className="plain" onClick={() => setCreating(true)}>{t('Tạo cửa hàng thật')}</button>}
    </div>}
    {!error && (companySecurity ? props.children : selectedScope && (!member || !branch) ?
        <section className="card desk-empty"><h1>{t("Chi nhánh chưa được cấp quyền")}</h1>
          <p>{t("Chọn chi nhánh được giao hoặc đăng nhập bằng tài khoản chủ doanh nghiệp hay quản lý của chi nhánh cần vào.")}</p>
          <div className="actions business-filters">{!staffMode && availableBusinesses()}
            <button className="button" type="button" onClick={props.onLogout}>{t("Đổi tài khoản")}</button></div>
        </section> : member ? <BranchContext member={member} branch={branch} branches={branches.data ?? []} mode={mode}
        active={active} staffMode={staffMode} previewAlert={activity.preview} onCreate={member.role === 'OWNER' ? () => setCreating(true) : undefined}
        company={company && !staffMode ? { businesses: selectable ?? [], selectBusiness: id => requestBranchChange(id),
          selectBranch: (id, destination) => requestBranchChange(member.tenant.id, id, destination) } : undefined}>{props.children}</BranchContext> :
        <p className="error" role="alert">{t("Bạn chưa được cấp quyền vào chi nhánh này.")}</p>)}
    {branchDialog}
  </Layout>;
}

function BranchContext({ member, branch, branches, mode, children, active, staffMode, previewAlert, onCreate, company }: {
  member: Membership; branch?: Branch; branches: Branch[]; mode?: WorkspaceMode; children: ReactNode;
  active: boolean; staffMode: boolean; previewAlert?: () => void; onCreate?: () => void; company?: CompanySelection;
}) {
  const { t } = useLanguage();
  if (!staffMode && !active && canView('subscription', member.role)) {
    if (!company) redirect(managementHref('subscription'));
    return <section>
      <div className="desk-page-title"><h1>{t("Gói dịch vụ")}</h1></div>
      <StoreSubscription key={member.tenant.id} member={member}/>
    </section>;
  }
  if (!active) return <p className="error" role="alert">{t("Cửa hàng đang bị tạm ngừng truy cập. Hãy liên hệ quản trị viên JUEE POS.")}</p>;
  if (!staffMode && !branch) {
    return <BranchSettings key={member.tenant.id} member={member} branches={branches} onCreate={onCreate}/>;
  }
  if (!branch || !mode) return <p className="error" role="alert">{t("Bạn chưa được cấp quyền vào chi nhánh này.")}</p>;
  return <BusinessContext.Provider key={`${branch.id}:${mode}:${staffMode}`} value={{ tenantId: member.tenant.id,
    branch, branches, membership: member, active, role: member.role, mode, staffMode, previewAlert, root: `/tenants/${member.tenant.id}/branches/${branch.id}`,
    company: company && { ...company, membership: member, createBusiness: onCreate } }}>
    {children}
  </BusinessContext.Provider>;
}

export function BusinessDashboard({ section = 'overview', bill, takeawayOrdering = false }: { section?: string; bill?: string; takeawayOrdering?: boolean }) {
  const { t } = useLanguage();
  const { mode, role, branch, staffMode, membership } = useBusiness();
  if (section === 'staff-work' || section === 'registers') {
    redirect(!staffMode && canView('company', role) ? managementHref('staff') : '/dashboard');
  }
  const managementTab = managementTabs.find(tab => tab === section);
  if (managementTab) {
    if (!staffMode && canView('company', role) && canView(managementTab, role)) {
      redirect(managementHref(managementTab));
    }
    return <p className="error" role="alert">{t("Tài khoản này chưa được cấp quyền quản lý mục này.")}</p>;
  }
  if (section === 'orders' && usesTables(mode)) {
    redirect(canView('tables', role) ? '/dashboard/tables' : '/dashboard');
  }
  const allowedSections = employeeSections(mode);
  if (staffMode && !allowedSections.includes(section as Section)) section = allowedSections[0];
  if (section === 'overview' && mode === 'HOTEL') section = 'hotel-rooms';
  if (section === 'overview' && mode === 'TICKETS') section = 'ticket-sales';
  if (!Object.hasOwn(navigation, section)) return <p role="alert" className="error">{t("Không tìm thấy mục này.")}</p>;
  const key = section as Section;
  if (key === 'overview') return usesTables(mode) ? <RestaurantHome/> : usesMemberships(mode) ? <MemberCheckIn/> : <RetailHome/>;
  const View = views[key];
  if (!View || !canView(key, role, branch.mode) || !modesFor(key).includes(mode)) return <section className="card desk-empty">
    <h1>{t(sectionTitle(key, mode))}</h1><p>{t("Mục này không khả dụng với chi nhánh hoặc quyền truy cập hiện tại.")}</p>
    <Link className="button" href="/dashboard">{t("Về tổng quan")}</Link>
  </section>;
  const hotelDesk = key === 'hotel-rooms' || key === 'hotel-bookings' || key === 'hotel-calendar';
  return <div className="service-workspace">
    {!hotelDesk && key !== 'kitchen' && <div className="desk-page-title">
      <h1>{t(key === 'takeaway' && takeawayOrdering ? 'Gọi món' : sectionTitle(key, mode))}</h1>
      {key === 'table-bookings' && usesTables(branch.mode) && <Link className="plain" href={dashboardHref('tables')}>{t("Về sơ đồ bàn")}</Link>}
      {desktop && !membership.tenant.demoMode && ['pos', 'payments', 'orders', 'takeaway'].includes(key) && canView('payments', role) && <CounterSync/>}
    </div>}
    {key === 'payments' ? <PaymentDesk key={`${branch.id}:${bill ?? ''}`} initialBill={bill}/> : <View/>}
  </div>;
}
