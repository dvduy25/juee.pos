'use client';

import Link from 'next/link';
import { Layers3 } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { api, setToken } from '@/services/api-client';

export function AdminPasswordRecovery() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  async function run(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Chưa xử lý được yêu cầu.'); }
    finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function requestCode() {
    return run(async () => {
      await api('/admin-auth/forgot-password', 'POST', { email });
      setStep('code');
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === 'email') return void requestCode();
    const element = event.currentTarget;
    const form = new FormData(element);
    const password = form.get('password');
    if (password !== form.get('confirmation')) {
      setError('Hai mật khẩu chưa khớp.');
      return;
    }
    void run(async () => {
      await api('/admin-auth/reset-password', 'POST', { email, code: form.get('code'), otp: form.get('otp'), password });
      setToken('');
      element.reset();
      setStep('done');
    });
  }

  return <main className="admin-auth">
    <section className="card admin-login" aria-labelledby="admin-recovery-title">
      <div className="admin-brand"><Layers3 size={25} aria-hidden="true"/> JUEE POS</div>
      <h1 id="admin-recovery-title">{step === 'email' ? 'Khôi phục mật khẩu Super Admin' : 'Đặt lại mật khẩu Super Admin'}</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {step === 'code' && <p className="admin-auth-feedback" role="status">
        Nếu email này thuộc tài khoản Super Admin, bạn sẽ nhận mã OTP gồm 6 chữ số, có hiệu lực trong 10 phút.
      </p>}
      {step === 'done' && <p className="admin-auth-feedback" role="status">
        Đã đặt lại mật khẩu. Hãy đăng nhập bằng mật khẩu mới và mã Authenticator ở lượt tiếp theo.
      </p>}
      {step !== 'done' && <form key={step} onSubmit={submit}>
        {step === 'email' ? <label>Email quản trị<input type="email" name="email" autoComplete="username" maxLength={254}
          value={email} onChange={event => setEmail(event.target.value)} required/></label> : <>
          <label>Email quản trị<input type="email" name="email" autoComplete="username" value={email} readOnly/></label>
          <label>Mã OTP gửi qua email<input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></label>
          <label>Mã từ ứng dụng Authenticator<input name="otp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></label>
          <label>Mật khẩu mới<input type="password" name="password" autoComplete="new-password" required minLength={16} maxLength={128}/></label>
          <label>Nhập lại mật khẩu mới<input type="password" name="confirmation" autoComplete="new-password" required minLength={16} maxLength={128}/></label>
        </>}
        <button className="button" disabled={pending}>
          {step === 'email' ? (pending ? 'Đang gửi…' : 'Gửi mã OTP') : (pending ? 'Đang xử lý…' : 'Đặt lại mật khẩu')}
        </button>
      </form>}
      <div className="admin-auth-links">
        <Link className="platform-link" href="/login">Quay lại đăng nhập</Link>
        {step === 'code' && <>
          <button className="plain" type="button" disabled={pending} onClick={() => void requestCode()}>Gửi lại mã</button>
          <button className="plain" type="button" disabled={pending} onClick={() => { setStep('email'); setError(''); }}>Đổi email</button>
        </>}
      </div>
    </section>
  </main>;
}
