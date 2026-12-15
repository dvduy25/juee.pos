'use client';

import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON, type RegistrationResponseJSON } from '@simplewebauthn/browser';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanFace } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { BusinessDialog } from '@/components/business-dialog';
import { api, setToken } from '@/services/api-client';
import { dateTime } from './admin-data';

type Passkey = { id: string; createdAt: string; lastUsedAt?: string };
const path = '/admin-auth/passkeys';
const passkeyQuery = ['admin-passkeys'];

export function AdminPasskeySettings() {
  const client = useQueryClient();
  const router = useRouter();
  const list = useQuery({ queryKey: passkeyQuery, queryFn: () => api<Passkey[]>(path) });
  const [proof, setProof] = useState<RegistrationResponseJSON>();
  const [revoking, setRevoking] = useState<Passkey>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  async function perform(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try { await action(); }
    catch (cause) {
      setError(cause instanceof DOMException && cause.name === 'NotAllowedError' ? 'Đăng ký thiết bị đã bị hủy hoặc hết thời gian.' :
        cause instanceof Error ? cause.message : 'Chưa xử lý được yêu cầu.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function beginRegistration() {
    const address = new URL(window.location.href);
    if (address.hostname !== 'localhost') {
      address.hostname = 'localhost';
      address.pathname = '/login';
      address.search = '?next=security';
      window.location.assign(address.href);
      return;
    }
    void perform(async () => {
      if (!browserSupportsWebAuthn()) throw new Error('Trình duyệt này chưa hỗ trợ passkey.');
      const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>(path + '/register/options', 'POST');
      setProof(await startRegistration({ optionsJSON }));
    });
  }

  function finishRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const otp = new FormData(event.currentTarget).get('otp');
    void perform(async () => {
      await api(path + '/register', 'POST', { response: proof, otp });
      setProof(undefined);
      await client.invalidateQueries({ queryKey: passkeyQuery });
    });
  }

  function revoke() {
    if (!revoking) return;
    void perform(async () => {
      const result = await api<{ signedOut: boolean }>(path + '/' + encodeURIComponent(revoking.id), 'DELETE');
      setRevoking(undefined);
      if (result.signedOut) {
        setToken('');
        client.clear();
        router.replace('/login');
      } else await client.invalidateQueries({ queryKey: passkeyQuery });
    });
  }

  return <>
    <div className="page-heading"><div><h1>Bảo mật đăng nhập</h1>
      <p>Đăng ký passkey để đăng nhập bằng Face ID, Windows Hello hoặc cách mở khóa thiết bị.</p></div></div>
    <section className="card platform-overview" aria-labelledby="admin-passkeys-title">
      <header className="desk-section-header"><h2 id="admin-passkeys-title">Passkey đã đăng ký</h2>
        <button type="button" className="button" disabled={pending} onClick={beginRegistration}><ScanFace size={17} aria-hidden="true"/> Thêm passkey</button>
      </header>
      {list.isLoading && <div className="skeleton" aria-label="Đang tải passkey"/>}
      {list.error && <p className="error" role="alert">{list.error.message}</p>}
      {error && !proof && !revoking && <p className="error" role="alert">{error}</p>}
      {list.data?.length === 0 && <p className="muted">Chưa đăng ký passkey.</p>}
      {list.data?.map(key => <div className="list-row" key={key.id}>
        <div><strong>Đăng ký lúc {dateTime(key.createdAt)}</strong><small>{key.lastUsedAt ? `Dùng gần nhất ${dateTime(key.lastUsedAt)}` : 'Chưa dùng để đăng nhập'}</small></div>
        <button type="button" className="plain" disabled={pending} onClick={() => { setError(''); setRevoking(key); }}>Thu hồi</button>
      </div>)}
    </section>
    {proof && <BusinessDialog title="Xác nhận đăng ký passkey" close={() => { setError(''); setProof(undefined); }} pending={pending}>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={finishRegistration}>
        <label>Mã từ ứng dụng Authenticator<input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required/></label>
        <button className="button" disabled={pending}>Lưu passkey</button>
      </form>
    </BusinessDialog>}
    {revoking && <BusinessDialog title="Thu hồi passkey" close={() => { setError(''); setRevoking(undefined); }} pending={pending}>
      <p className="muted admin-auth-feedback">Thiết bị này sẽ cần đăng ký lại để đăng nhập. Các phiên đã mở bằng passkey này sẽ kết thúc.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" className="button" disabled={pending} onClick={revoke}>Xác nhận thu hồi</button>
    </BusinessDialog>}
  </>;
}
