'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, LoaderCircle, LogOut } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { AuthScene } from '@/features/auth/auth-scene';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';
import { cloudBackupHref } from './cloud-backups';

const setupKey = ['desktop-recovery-setup'];
type Setup = { state: 'none' | 'restart' } | { state: 'available'; bytes: number } |
  { state: 'web'; stores: number; branches: number };

export function DesktopRecovery({ children, onLogout }: { children: ReactNode; onLogout: () => void }) {
  const { t, language } = useLanguage();
  const client = useQueryClient();
  const status = useQuery({
    queryKey: setupKey, queryFn: () => api<Setup>('/desktop-backups/setup'), retry: false, staleTime: Infinity,
  });
  const [action, setAction] = useState<'skip' | 'restore'>();
  const [error, setError] = useState('');

  async function choose(choice: 'skip' | 'restore') {
    if (action) return;
    setAction(choice);
    setError('');
    try {
      await api(`/desktop-backups/setup/${choice}`, 'POST');
      client.setQueryData<Setup>(setupKey, { state: choice === 'skip' ? 'none' : 'restart' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa tải được dữ liệu cloud.');
    } finally {
      setAction(undefined);
    }
  }

  if (status.data?.state === 'none') return children;
  const checking = status.isFetching;
  const ready = status.data?.state === 'restart';
  const available = status.data?.state === 'available' ? status.data : undefined;
  const web = status.data?.state === 'web' ? status.data : undefined;
  const megabytes = !!available && available.bytes >= 1024 * 1024;
  const size = available && new Intl.NumberFormat(language === 'en' ? 'en-US' : 'vi-VN', { maximumFractionDigits: 1 })
    .format(available.bytes / (megabytes ? 1024 * 1024 : 1024));
  const sizeLabel = available ? size + (megabytes ? ' MB' : ' KB') : '';
  const title = ready ? 'Đã tải dữ liệu từ cloud' : web ? 'Tải dữ liệu từ JUEE POS Web' :
    available ? 'Tải dữ liệu từ cloud?' : 'Kiểm tra dữ liệu cloud';
  const description = ready ? 'Thoát và mở lại JUEE POS, rồi đăng nhập để sử dụng dữ liệu đã tải.' :
    available ? 'Máy này chưa có dữ liệu. Tài khoản của bạn có bản sao lưu trên cloud.' : undefined;

  return <AuthScene interactive size="medium" step="recovery" focusTitle title={t(title)} description={description && t(description)}
    headerAction={<button className="plain access-logout" type="button" onClick={onLogout} disabled={!!action}>
      <LogOut size={17} aria-hidden="true"/> {t('Đăng xuất')}
    </button>}>
    {checking && <p className="notice" role="status">{t('Đang kiểm tra dữ liệu cloud…')}</p>}
    {status.error && <p className="error access-feedback" role="alert">{t(status.error.message)}</p>}
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    {(available || web) && !ready && <div className="access-form">
      <p className="access-note">{web ? t('{0} cửa hàng và {1} chi nhánh trên JUEE POS Web.', web.stores, web.branches) :
        t('Dung lượng bản sao {0}', sizeLabel)}</p>
      <button className="button access-submit" type="button" onClick={() => void choose('restore')} disabled={!!action || checking}>
        {action === 'restore' ? <LoaderCircle className="access-spinner" size={18} aria-hidden="true"/> :
          <CloudDownload size={18} aria-hidden="true"/>}
        {t(action === 'restore' ? 'Đang tải và kiểm tra dữ liệu…' : 'Tải dữ liệu về máy')}
      </button>
    </div>}
    {!ready && !checking && <div className="access-help">
      {(status.error || error) && <button className="plain" type="button" disabled={!!action} onClick={() => {
        setError('');
        void status.refetch();
      }}>{t('Kiểm tra lại')}</button>}
      <Link href={cloudBackupHref}>{t('Sao lưu đám mây')}</Link>
      <button className="plain" type="button" onClick={() => void choose('skip')} disabled={!!action}>{t('Bắt đầu mới')}</button>
    </div>}
  </AuthScene>;
}
