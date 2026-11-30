'use client';

import { useLanguage } from '@/i18n/language';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { api, restore, setToken, ApiError } from '@/services/api-client';
import { readPreparedWorkspace, releasePreparedWorkspace, workspaceQueries, type BranchSelection, type WorkspaceUser } from '@/services/workspace-start';
import { PageLoading } from './page-loading';

export type { BranchSelection } from '@/services/workspace-start';

export type WorkspaceLayoutProps = {
  user: WorkspaceUser;
  dark: boolean;
  fromLogin: boolean;
  onThemeChange: () => void;
  onLogout: () => void;
  onWorkModeChange: (staffMode: WorkspaceUser['staffMode']) => void;
  onBranchChange: (scope: BranchSelection) => void;
  error: string;
  children: ReactNode;
};

type WorkspaceProps = {
  layout: ComponentType<WorkspaceLayoutProps>;
  children: ReactNode;
};

export function Workspace({ layout, children }: WorkspaceProps) {
  const [prepared] = useState(readPreparedWorkspace);
  const [client] = useState(() => prepared?.client ?? workspaceQueries());
  return <QueryClientProvider client={client}><Shell layout={layout} prepared={prepared}>{children}</Shell></QueryClientProvider>;
}

function Shell({ layout: Layout, children, prepared }: WorkspaceProps & { prepared: ReturnType<typeof readPreparedWorkspace> }) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [user, setUser] = useState(prepared?.user);
  const [error, setError] = useState('');
  const [dark, setDark] = useState(false);

  function toggleTheme() {
    localStorage.setItem('juee-theme', dark ? 'light' : 'dark');
    setDark(!dark);
  }

  useEffect(() => {
    try { setDark(localStorage.getItem('juee-theme') === 'dark'); } catch { /* Use the default theme. */ }
    if (prepared) {
      releasePreparedWorkspace(prepared);
      return;
    }
    let mounted = true;
    const goToLogin = () => {
      const { pathname, search, hash } = window.location;
      router.replace('/login?' + new URLSearchParams({ next: pathname + search + hash }));
    };
    restore().then(ok => ok ? api<WorkspaceUser>('/auth/me') : undefined).then(result => {
      if (!mounted) return;
      if (result) setUser(result);
      else goToLogin();
    }).catch(cause => {
      if (!mounted) return;
      if (cause instanceof ApiError && cause.status === 401) goToLogin();
      else setError(cause instanceof ApiError ? cause.message : 'Không thể tải phiên đăng nhập.');
    });
    return () => { mounted = false; };
  }, [prepared, router]);

  useEffect(() => {
    const syncMode = (event: StorageEvent) => {
      if (event.key === 'juee-work-mode-change') window.location.reload();
    };
    window.addEventListener('storage', syncMode);
    return () => window.removeEventListener('storage', syncMode);
  }, []);

  async function logout() {
    try {
      await api('/auth/logout', 'POST');
      setToken(''); queryClient.clear(); setUser(undefined); setError('');
      router.replace('/login');
    } catch { setError('Không thể đăng xuất. Vui lòng thử lại.'); }
  }

  if (!user && !error) return <PageLoading fullPage dark={dark}/>;
  if (!user) return <div className={`auth ${dark ? 'dark' : ''}`}>
    <div className="card auth-card">
      <p role="alert" className="error">{t(error)}</p>
      <button className="plain" type="button" onClick={() => window.location.reload()}>{t("Thử lại")}</button>
      <Link className="plain" href="/login">{t("Trang đăng nhập")}</Link>
    </div>
  </div>;

  return <Layout user={user} dark={dark} fromLogin={!!prepared} onThemeChange={toggleTheme} onLogout={logout} error={error}
    onWorkModeChange={staffMode => { setUser(previous => previous && { ...previous, staffMode }); setError(''); }}
    onBranchChange={selectedBranch => { setUser(previous => previous && { ...previous, selectedBranch }); setError(''); }}>{children}</Layout>;

}
