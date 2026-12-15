'use client';

import Link from 'next/link';
import { Layers3 } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { api, setToken } from '@/services/api-client';

const steps = {
  email: { title: 'Khôi phục mật khẩu Super Admin', action: 'Gửi mã OTP' },
  code: { title: 'Nhập mã OTP email', action: 'Xác minh mã OTP' },
  authenticator: { title: 'Nhập mã Authenticator', action: 'Xác minh mã Authenticator' },
  password: { title: 'Đặt mật khẩu mới', action: 'Lưu mật khẩu mới' },
  done: { title: 'Đã đặt lại mật khẩu' },
} as const;

export function AdminPasswordRecovery() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<keyof typeof steps>('email');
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
    if (step === 'code') return void run(async () => {
      await api('/admin-auth/reset-password/verify-email', 'POST', { email, code: form.get('code') });
      setStep('authenticator');
    });
    if (step === 'authenticator') return void run(async () => {
      await api('/admin-auth/reset-password/verify-authenticator', 'POST', { otp: form.get('otp') });
      setStep('password');
    });
    if (step !== 'password') return;
    const password = form.get('password');
    if (password !== form.get('confirmation')) {
      setError('Hai mật khẩu chưa khớp.');
      return;
    }
    void run(async () => {
      await api('/admin-auth/reset-password', 'POST', { password });
      setToken('');
      element.reset();
      setStep('done');
    });
  }

  function startOver() {
    setStep('email');
    setError('');
  }

  return <main className="admin-auth">
    <section className="card admin-login" aria-labelledby="admin-recovery-title">
      <div className="admin-brand"><Layers3 size={25} aria-hidden="true"/> JUEE POS</div>
      <h1 id="admin-recovery-title">{steps[step].title}</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {step === 'code' && <p className="admin-auth-feedback" role="status">
        Nếu email này thuộc tài khoản Super Admin, bạn sẽ nhận mã OTP gồm 6 chữ số, có hiệu lực trong 10 phút.
      </p>}
      {step === 'done' && <p className="admin-auth-feedback" role="status">
        Hãy đăng nhập bằng mật khẩu mới và mã Authenticator ở lượt tiếp theo.
      </p>}
      {step !== 'done' && <form key={step} onSubmit={submit}>
        {step === 'email' && <label>Email quản trị<input type="email" name="email" autoComplete="username" maxLength={254}
          value={email} onChange={event => setEmail(event.target.value)} required/></label>}
        {step === 'code' && <label>Mã OTP gửi qua email<input name="code" autoComplete="one-time-code" inputMode="numeric"
          pattern="[0-9]{6}" maxLength={6} required autoFocus/></label>}
        {step === 'authenticator' && <label>Mã từ ứng dụng Authenticator<input name="otp" autoComplete="one-time-code" inputMode="numeric"
          pattern="[0-9]{6}" maxLength={6} required autoFocus/></label>}
        {step === 'password' && <>
          <label>Mật khẩu mới<input type="password" name="password" autoComplete="new-password" required minLength={16} maxLength={128} autoFocus/></label>
          <label>Nhập lại mật khẩu mới<input type="password" name="confirmation" autoComplete="new-password" required minLength={16} maxLength={128}/></label>
        </>}
        <button className="button" disabled={pending}>
          {pending ? 'Đang xử lý…' : steps[step].action}
        </button>
      </form>}
      <div className="admin-auth-links">
        <Link className="platform-link" href="/login">Quay lại đăng nhập</Link>
        {step === 'code' && <>
          <button className="plain" type="button" disabled={pending} onClick={() => void requestCode()}>Gửi lại mã</button>
          <button className="plain" type="button" disabled={pending} onClick={startOver}>Đổi email</button>
        </>}
        {(step === 'authenticator' || step === 'password') &&
          <button className="plain" type="button" disabled={pending} onClick={startOver}>Bắt đầu lại</button>}
      </div>
    </section>
  </main>;
}
