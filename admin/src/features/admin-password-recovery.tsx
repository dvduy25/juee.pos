'use client';

import Link from 'next/link';
import { Layers3 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, setToken } from '@/services/api-client';

export function AdminPasswordRecovery() {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [status, setStatus] = useState<'sent' | 'changed'>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const resetting = Boolean(linkToken);
  const validLink = /^[a-f0-9]{64}$/.test(linkToken ?? '');

  useEffect(() => {
    function readLink() {
      setLinkToken(new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
      setStatus(undefined);
      setError('');
    }
    readLink();
    window.addEventListener('hashchange', readLink);
    return () => window.removeEventListener('hashchange', readLink);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const password = form.get('password');
    if (resetting && password !== form.get('confirmation')) {
      setError('Hai mật khẩu chưa khớp.');
      return;
    }

    submitting.current = true;
    setPending(true);
    setStatus(undefined);
    setError('');
    try {
      if (resetting) {
        await api('/admin-auth/reset-password', 'POST', { token: linkToken, password, otp: form.get('otp') });
        setToken('');
        window.history.replaceState(window.history.state, '', window.location.pathname);
        element.reset();
        setStatus('changed');
      } else {
        await api('/admin-auth/forgot-password', 'POST', { email: form.get('email') });
        setStatus('sent');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa xử lý được yêu cầu.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return <main className="admin-auth">
    <section className="card admin-login" aria-labelledby="admin-recovery-title">
      <div className="admin-brand"><Layers3 size={25} aria-hidden="true"/> JUEE POS</div>
      <h1 id="admin-recovery-title">{resetting ? 'Đặt lại mật khẩu Super Admin' : 'Khôi phục mật khẩu Super Admin'}</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {resetting && !validLink && <p className="error" role="alert">Liên kết không hợp lệ. Hãy yêu cầu liên kết mới.</p>}
      {status === 'sent' && <p className="admin-auth-feedback" role="status">
        Nếu email này thuộc tài khoản Super Admin, bạn sẽ nhận được liên kết. Hãy mở liên kết trên máy đang chạy Super Admin.
      </p>}
      {status === 'changed' && <p className="admin-auth-feedback" role="status">
        Đã đặt lại mật khẩu. Hãy đăng nhập bằng mật khẩu mới và mã Authenticator ở lượt tiếp theo.
      </p>}
      {linkToken !== null && status !== 'changed' && (!resetting || validLink) && <form onSubmit={submit}>
        {resetting ? <>
          <label>Mã từ ứng dụng Authenticator<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></label>
          <label>Mật khẩu mới<input type="password" name="password" autoComplete="new-password" required minLength={16} maxLength={128}/></label>
          <label>Nhập lại mật khẩu mới<input type="password" name="confirmation" autoComplete="new-password" required minLength={16} maxLength={128}/></label>
        </> : <label>Email quản trị<input type="email" name="email" autoComplete="username" maxLength={254} required/></label>}
        <button className="button" disabled={pending}>
          {resetting ? (pending ? 'Đang lưu…' : 'Đặt lại mật khẩu') : (pending ? 'Đang gửi…' : 'Gửi liên kết qua email')}
        </button>
      </form>}
      <div className="admin-auth-links">
        <Link className="platform-link" href="/login">Quay lại đăng nhập</Link>
        {resetting && status !== 'changed' && <a className="platform-link" href="/reset-password">Yêu cầu liên kết mới</a>}
      </div>
    </section>
  </main>;
}
