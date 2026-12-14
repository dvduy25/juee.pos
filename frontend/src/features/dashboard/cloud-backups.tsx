'use client';

import { useLanguage } from '@/i18n/language';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, CloudUpload } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { api } from '@/services/api-client';
import { RetailSync, retailSyncStatusKey } from './retail-sync';

export { cloudBackupHref } from './navigation';
const statusKey = ['desktop-cloud-backup-status'];

type BackupStatus = { restartRequired: boolean; empty: boolean; running: boolean; automatic: boolean; savedAt?: string; automaticError?: string };
type Backup = { savedAt: string; size: number };
type WebData = { stores: number; branches: number };
type Action = 'backup' | 'restore' | 'import-web' | 'check' | 'enable' | 'disable' | 'sync-enable' | 'sync-disable';
const autoErrors: Record<string, string> = {
  connection: 'Đang chờ kết nối cloud. JUEE POS sẽ tự thử lại.',
  permission: 'Quyền sao lưu đã thay đổi. Hãy nhập mật khẩu để kết nối lại.',
  conflict: 'Bản sao trên cloud đã thay đổi. Hãy kiểm tra trước khi tiếp tục sao lưu.',
  size: 'Bản sao vượt giới hạn 64 MB.',
  archive: 'Chưa tạo được bản sao trên máy. Hãy kiểm tra dung lượng trống.',
};

export function CloudBackups({ showTitle = true }: { showTitle?: boolean }) {
  const { t, language } = useLanguage();
  const formId = useId();
  const client = useQueryClient();
  const state = useQuery({ queryKey: statusKey, queryFn: () => api<BackupStatus>('/desktop-backups/status'),
    refetchInterval: 5000, networkMode: 'always' });
  const [action, setAction] = useState<Action>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [remote, setRemote] = useState<Backup | null>();
  const [web, setWeb] = useState<WebData>();
  const [restart, setRestart] = useState(false);
  const current = state.data;
  const needsRestart = restart || !!current?.restartRequired;
  const busy = !!action || !current || current.running || needsRestart;
  const date = (value: string) => new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'vi-VN', {
    dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(value));
  const explainError = current?.automaticError && autoErrors[current.automaticError];
  const enable = !current?.automatic || current.automaticError === 'permission';

  async function run(type: Action, password?: FormDataEntryValue | null) {
    if (busy) return;
    setAction(type);
    setFeedback(undefined);
    const sync = type === 'sync-enable' || type === 'sync-disable';
    try {
      if (sync) {
        const enabled = type === 'sync-enable';
        await api('/desktop-backups/sync', 'POST', enabled ? { enabled, password } : { enabled });
        await client.invalidateQueries({ queryKey: retailSyncStatusKey });
        setFeedback({ text: enabled ? 'Đã bật đồng bộ với web.' : 'Đã tắt đồng bộ với web.' });
      } else if (type === 'enable' || type === 'disable') {
        await api('/desktop-backups/automatic', 'POST', type === 'enable' ? { enabled: true, password } : { enabled: false });
        setFeedback({ text: type === 'enable' ? 'Đã bật sao lưu tự động.' : 'Đã tắt sao lưu tự động.' });
      } else if (type === 'check') {
        const result = await api<{ backup: Backup | null; web: WebData }>('/desktop-backups/check', 'POST', { password });
        setRemote(result.backup);
        setWeb(result.web);
      } else {
        const result = await api<Backup>(`/desktop-backups/${type}`, 'POST', { password });
        if (type === 'restore' || type === 'import-web') setRestart(true);
        else {
          setRemote(result);
          setFeedback({ text: 'Đã lưu bản sao mới nhất trên cloud.' });
        }
      }
      await state.refetch();
      return true;
    } catch (cause) {
      setFeedback({ text: cause instanceof Error ? cause.message :
        sync ? 'Chưa cập nhật được chế độ đồng bộ.' : 'Tác vụ sao lưu chưa thành công.', error: true });
    } finally {
      setAction(undefined);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = (event.nativeEvent as SubmitEvent).submitter;
    const type = button instanceof HTMLButtonElement ? button.value as Action : 'check';
    if ((type === 'restore' || type === 'import-web') && !current?.empty &&
        !window.confirm(t('Khi mở lại ứng dụng, bạn sẽ dùng dữ liệu vừa tải. Dữ liệu trước đó vẫn được giữ trên máy. Tiếp tục?'))) return;
    if (type === 'backup' && !window.confirm(t('Lưu dữ liệu của máy này làm bản sao mới nhất trên cloud?'))) return;
    if (await run(type, new FormData(form).get('password')) && type !== 'check') form.reset();
  }

  return <>
  <section className="card" id="cloud-backup">
    {showTitle && <h2><CloudUpload size={20} aria-hidden="true"/> {t('Sao lưu đám mây')}</h2>}
    {needsRestart ? <>
      <p className="notice" role="status">{t('Bản sao đã sẵn sàng. Thoát và mở lại JUEE POS, rồi đăng nhập qua Internet để sử dụng bản khôi phục.')}</p>
      {typeof document !== 'undefined' && document.documentElement.hasAttribute('data-juee-android-local') &&
        <button className="button" type="button" onClick={() => window.dispatchEvent(new Event('juee:restart-local'))}>
          {t('Mở lại ứng dụng')}
        </button>}
    </> : <>
      <form id={formId} method="post" onSubmit={submit}>
        <label>{t('Mật khẩu tài khoản cloud')}
          <input name="password" type="password" autoComplete="current-password" minLength={12} maxLength={128}
            aria-describedby={formId + '-password-help'} required disabled={busy}/>
        </label>
        <p className="muted" id={formId + '-password-help'}>{t('Dùng chung mật khẩu này cho sao lưu, khôi phục và bật đồng bộ với web.')}</p>
        <div className="actions">
          <button className="plain" value="check" disabled={busy}>{t(action === 'check' ? 'Đang kiểm tra dữ liệu cloud…' : 'Kiểm tra dữ liệu cloud')}</button>
          <button className="button" value="import-web" disabled={busy}>
            <CloudDownload size={17} aria-hidden="true"/> {t(action === 'import-web' ? 'Đang tải dữ liệu web…' : 'Tải dữ liệu từ JUEE POS Web')}
          </button>
          <button className="plain" value="restore" disabled={busy}>
            {t(action === 'restore' ? 'Đang tải và kiểm tra dữ liệu…' : 'Tải bản sao Offline')}
          </button>
          {!current?.empty && <button className="plain" value="backup" disabled={busy}>{t(action === 'backup' ? 'Đang sao lưu…' : 'Sao lưu ngay')}</button>}
          {enable && <button className="plain" value="enable" disabled={busy}>
            {t(current?.automatic ? 'Kết nối lại sao lưu tự động' : 'Bật sao lưu tự động')}
          </button>}
        </div>
      </form>
      {feedback && <p className={feedback.error ? 'error' : 'success'} role={feedback.error ? 'alert' : 'status'}>{t(feedback.text)}</p>}
      <div className="list-row">
        <div>
          <strong>{t('Sao lưu tự động')}</strong>
          <small>{current ? t(current.automatic ? 'Đang bật' : 'Đang tắt') : t('Đang tải')}</small>
        </div>
        {current?.automatic && <button className="plain" type="button" disabled={busy} onClick={() => void run('disable')}>
          {t('Tắt sao lưu tự động')}
        </button>}
      </div>
      {current?.running ? <p className="notice" role="status">{t('Đang xử lý bản sao lưu…')}</p> : explainError && <p className="notice" role="status">{t(explainError)}</p>}
      {current?.savedAt && <p className="muted">{t('Lưu lên cloud lần cuối lúc {0}', date(current.savedAt))}</p>}
      <p className="muted">{t('Khi bật, ứng dụng sẽ sao lưu các thay đổi khi đang mở và có Internet. Giới hạn mỗi bản sao là 64 MB.')}</p>
      {web && <p className="notice" role="status">{t(web.stores ? '{0} cửa hàng và {1} chi nhánh trên JUEE POS Web.' :
        'Tài khoản này chưa có cửa hàng đứng tên trên JUEE POS Web.', web.stores, web.branches)}</p>}
      {remote === null && <p className="muted">{t('Chưa có bản sao lưu từ ứng dụng Offline.')}</p>}
      {remote && <p className="notice" role="status">{t('Bản sao Offline được lưu lúc {0}', date(remote.savedAt))}</p>}
    </>}
    {state.error && <p className="error" role="alert">{t(state.error.message)}</p>}
  </section>
  {!needsRestart && <RetailSync formId={formId} busy={busy} onDisable={() => void run('sync-disable')}/>}
  </>;
}
