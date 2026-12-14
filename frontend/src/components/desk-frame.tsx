'use client';

import { useLanguage } from '@/i18n/language';
import { LanguageSwitch } from '@/components/language-switch';
import { Suspense, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronDown, CloudUpload, Layers3, LogOut, Menu, Moon, Shield, Sun, X } from 'lucide-react';
import { maskAccountContact } from '@/lib/format';
import type { WorkspaceLayoutProps } from './workspace';
import { FullscreenButton } from './fullscreen-button';
import { cloudBackupHref } from '@/features/dashboard/cloud-backups';

type FrameProps = Pick<WorkspaceLayoutProps, 'user' | 'dark' | 'onThemeChange' | 'onLogout' | 'error' | 'children'> & {
  theme: string;
  brandHref: string;
  area: string;
  heading: ReactNode;
  navigation: ReactNode;
  footer?: ReactNode;
  picker?: ReactNode;
  toolbar?: ReactNode;
  quickActions?: ReactNode;
  workMode?: ReactNode;
  alertControl?: ReactNode;
  activityNotice?: ReactNode;
  accountSecurityHref?: string;
};

function DeskHeadingMotion({ content }: { content: RefObject<HTMLElement | null> }) {
  const pathname = usePathname();
  const tab = useSearchParams().get('tab');

  useEffect(() => {
    const heading = content.current?.querySelector('h1');
    if (!heading?.animate || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    // Animate the heading without remounting the workspace or affecting sticky panels.
    const motion = heading.animate([{ opacity: 0.8, translate: '0 6px' }, { opacity: 1, translate: '0 0' }],
      { duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    return () => motion.cancel();
  }, [content, pathname, tab]);

  return null;
}

export function DeskFrame({ user, dark, onThemeChange, onLogout, error, children, theme, brandHref, area, heading,
  navigation, footer, picker, toolbar, quickActions, workMode, alertControl, activityNotice, accountSecurityHref }: FrameProps) {
  const { t } = useLanguage();
  const drawer = useRef<HTMLDialogElement>(null);
  const account = useRef<HTMLDetailsElement>(null);
  const content = useRef<HTMLElement>(null);
  const brand = <Link className="desk-brand" href={brandHref} onClick={() => drawer.current?.close()}>
    <span><Layers3 size={21} aria-hidden="true"/></span>
    <div><strong>JUEE POS</strong><small>{area}</small></div>
  </Link>;
  return <div className={`desk-frame${dark ? ' dark' : ''}`} data-theme={theme}>
    <aside className="desk-sidebar">
      {brand}<nav aria-label={area}>{navigation}</nav>{footer}
    </aside>
    <div className="desk-workspace">
      <header className="desk-top" data-fullscreen-header>
        <button className="desk-icon desk-menu-toggle" type="button" aria-label={t("Mở điều hướng")} aria-haspopup="dialog"
          onClick={() => drawer.current?.showModal()}><Menu size={21}/></button>
        <div className="desk-where">{picker || heading}</div>
        <div className="desk-account" data-fullscreen-actions>
          {workMode}
          {alertControl}
          <LanguageSwitch/>
          <FullscreenButton className="desk-icon"/>
          <button className="desk-icon" type="button" aria-label={t("Giao diện tối")} aria-pressed={dark}
            title={dark ? t("Chuyển sang giao diện sáng") : t("Chuyển sang giao diện tối")} onClick={onThemeChange}>
            {dark ? <Sun size={18}/> : <Moon size={18}/>}
          </button>
          <details ref={account} className="desk-profile">
            <summary className="desk-profile-trigger" aria-label={t("Tài khoản")}>
              <span className="desk-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
              <span className="desk-username">{user.name}</span><ChevronDown size={14} aria-hidden="true"/>
            </summary>
            <div className="desk-profile-menu">
              <div className="desk-profile-identity"><strong>{user.name}</strong><small>{maskAccountContact(user)}</small></div>
              {accountSecurityHref && <Link className="plain" href={accountSecurityHref} onClick={() => { if (account.current) account.current.open = false; }}>
                <Shield size={16}/> {t("Bảo mật tài khoản")}</Link>}
              {process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true' && !user.staffMode &&
                <Link className="plain" href={cloudBackupHref} onClick={() => { if (account.current) account.current.open = false; }}>
                  <CloudUpload size={16}/> {t('Sao lưu đám mây')}</Link>}
              <button className="plain" type="button" onClick={() => { if (account.current) account.current.open = false; onLogout(); }}>
                <LogOut size={16}/> {t("Đổi tài khoản")}</button>
            </div>
          </details>
        </div>
      </header>
      {toolbar && <div className="desk-toolbar">{toolbar}</div>}
      {quickActions}
      <main ref={content} className="desk-content">{error && <p className="error" role="alert">{t(error)}</p>}{children}</main>
      {activityNotice}
      <Suspense fallback={null}><DeskHeadingMotion content={content}/></Suspense>
    </div>
    <dialog className="desk-drawer" ref={drawer} aria-label={area}
      onClick={event => {
        const panel = event.currentTarget;
        if (event.target !== panel) return;
        const { left, right, top, bottom } = panel.getBoundingClientRect();
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) panel.close();
      }}>
      <header>{brand}<button type="button" className="desk-icon" aria-label={t("Đóng điều hướng")} onClick={() => drawer.current?.close()}><X size={21}/></button></header>
      <div className="desk-drawer-body" onClick={event => {
        if (event.target instanceof Element && event.target.closest('a')) drawer.current?.close();
      }}>
        {picker && <div className="desk-drawer-picker" onChange={() => drawer.current?.close()}>{picker}</div>}
        <nav aria-label={area}>{navigation}</nav>
        {footer}
      </div>
    </dialog>
  </div>;
}
