'use client';

import { useLanguage } from '@/i18n/language';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { ApiError, api, restore, setToken } from '@/services/api-client';
import { prepareWorkspace } from '@/services/workspace-start';
import { value, vietnamLocalTime } from '@/lib/format';
import { AuthScene } from './auth-scene';

const otpChannelLabels = { ZALO: 'Zalo', SMS: 'SMS' } as const;
const desktop = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';
const accountWebsite = desktop ? 'https://juee-pos-web.onrender.com' : '';
type OtpChannel = keyof typeof otpChannelLabels;
type OtpOptions = { required: boolean; channels: OtpChannel[] };

const googleMessages: Record<string, string> = {
  unavailable: 'Trang này chưa bật đăng nhập bằng Google.',
  expired: 'Yêu cầu đăng nhập Google đã hết hạn. Vui lòng thử lại.',
  cancelled: 'Bạn đã hủy đăng nhập bằng Google.',
  failed: 'Chưa đăng nhập được bằng Google. Vui lòng thử lại.',
  existing: 'Email này đã có tài khoản JUEE POS. Hãy đăng nhập bằng email và mật khẩu.',
  restricted: 'Tài khoản này chưa được phép đăng nhập vào quầy.',
  unsupported_email: 'Hãy chọn tài khoản Gmail hoặc Google Workspace, hoặc đăng ký bằng số điện thoại.',
};

const zaloMessages: Record<string, string> = {
  unavailable: 'Trang này chưa bật đăng nhập bằng Zalo.',
  expired: 'Yêu cầu đăng nhập Zalo đã hết hạn. Vui lòng thử lại.',
  cancelled: 'Bạn đã hủy đăng nhập bằng Zalo.',
  failed: 'Chưa đăng nhập được bằng Zalo. Vui lòng thử lại.',
  restricted: googleMessages.restricted,
};
const socialProviders = ['google', 'zalo'] as const;
type SocialProvider = typeof socialProviders[number];
const socialMessages = { google: googleMessages, zalo: zaloMessages };
const socialLabels = {
  google: { login: 'Tiếp tục với Google', register: 'Đăng ký bằng Google', finish: 'Hoàn tất đăng ký Google' },
  zalo: { login: 'Tiếp tục với Zalo', register: 'Đăng ký bằng Zalo', finish: 'Hoàn tất đăng ký Zalo' },
};

function SocialAccess({ from }: { from: 'login' | 'register' }) {
  const { t } = useLanguage();
  const [available, setAvailable] = useState<SocialProvider[]>([]);
  const [next, setNext] = useState('');
  const [message, setMessage] = useState('');
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    let mounted = true;
    const search = new URLSearchParams(window.location.search);
    const currentOrigin = window.location.origin;
    for (const provider of socialProviders) {
      const status = search.get(provider);
      if (status && Object.hasOwn(socialMessages[provider], status)) setMessage(socialMessages[provider][status]);
    }
    setNext(search.get('next') ?? '');
    setOrigin(currentOrigin);
    api<Partial<Record<SocialProvider, boolean>>>(`/auth/providers?${new URLSearchParams({ origin: currentOrigin })}`)
      .then(result => { if (mounted) setAvailable(socialProviders.filter(provider => result[provider] === true)); })
      .catch(() => {});
    return () => { mounted = false; };
  }, []);

  if (!available.length && !message) return null;
  const registering = from === 'register';
  const params = new URLSearchParams({ from, origin, transition: 'access', ...(next && { next }) });
  const divider = <div className="access-divider"><span>{registering ? t("hoặc đăng ký bằng số điện thoại") : t("hoặc")}</span></div>;
  return <div className={registering ? 'access-provider access-provider-first' : 'access-provider'}>
    {message && <p className="error access-feedback" role="alert">{t(message)}</p>}
    {available.length > 0 && <>
      {!registering && divider}
      {available.map(provider => <a key={provider} className="access-social"
        href={`/api/v1/auth/${provider}/start?${params}`} referrerPolicy="no-referrer">
        {provider === 'google' && <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg"
          width="18" height="18" alt="" referrerPolicy="no-referrer"/>}
        {t(socialLabels[provider][from])}
      </a>)}
      {registering && divider}
    </>}
  </div>;
}

function PasswordField({ name, label, registering, hint, invalid, onInput }: {
  name: string; label: string; registering?: boolean; hint?: string; invalid?: boolean; onInput?: () => void;
}) {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);
  return <div className="access-field access-password-field"><label htmlFor={name}>{label}</label>
    <span className="access-password">
      <input id={name} name={name} type={visible ? 'text' : 'password'}
        autoComplete={registering ? 'new-password' : 'current-password'} minLength={12} maxLength={128} required
        aria-describedby={hint ? `${name}-hint` : invalid ? 'confirm-error' : undefined}
        aria-invalid={invalid || undefined} onInput={onInput}/>
      <button className="access-eye" type="button" aria-label={`${visible ? t('Ẩn') : t('Hiện')} ${label.toLowerCase()}`}
        onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff size={18} aria-hidden="true"/> : <Eye size={18} aria-hidden="true"/>}
      </button>
    </span>
    {hint && <small id={`${name}-hint`}>{hint}</small>}
    {invalid && <small id="confirm-error" className="access-field-error" role="alert">{t("Hai mật khẩu chưa khớp.")}</small>}
  </div>;
}

function RegistrationIdentityFields() {
  const { t } = useLanguage();
  const [options, setOptions] = useState<OtpOptions>();
  const [selected, setSelected] = useState<OtpChannel>();
  const [sent, setSent] = useState<OtpChannel>();
  const phone = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const { run, pending, error, coolingDown, wait, clearError } = useAuthSubmit();
  const channel = selected ?? options?.channels?.[0];

  useEffect(() => {
    let mounted = true;
    api<OtpOptions>('/auth/registration-otp')
      .then(result => { if (mounted) setOptions(result); }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  function sendOtp() {
    if (!channel || !phone.current?.reportValidity()) return;
    const number = phone.current.value.trim();
    setSent(undefined);
    void run(async () => {
      const result = await api<{ resendAfterSeconds: number }>('/auth/registration-otp', 'POST', { phone: number, channel });
      wait(result.resendAfterSeconds);
      if (phone.current?.value.trim() === number && code.current) {
        code.current.value = '';
        code.current.focus();
        setSent(channel);
      }
    });
  }

  return <>
    <label className="access-field">{t("Số điện thoại")}
      <input ref={phone} name="phone" type="tel" autoComplete="tel" maxLength={32} placeholder="09xx xxx xxx" required
        onInput={() => { setSent(undefined); clearError(); if (code.current) code.current.value = ''; }}/>
    </label>
    {options?.required && (channel ? <>
      <div className="access-otp-actions">
        <div className="access-field">
          <label htmlFor="registration-otp-channel">{t("Kênh nhận mã OTP")}</label>
          <select id="registration-otp-channel" value={channel} onChange={event => setSelected(event.target.value as OtpChannel)} disabled={pending}>
            {options.channels.map(item => <option key={item} value={item}>{otpChannelLabels[item]}</option>)}
          </select>
        </div>
        <button className="plain" type="button" onClick={sendOtp} disabled={pending || coolingDown}>
          {t(pending ? "Đang gửi mã…" : coolingDown ? "Chờ gửi lại mã" : sent ? "Gửi lại mã OTP" : "Gửi mã OTP")}
        </button>
      </div>
      <label className="access-field">{t("Mã OTP 6 chữ số")}
        <input ref={code} name="otp" className="access-code" inputMode="numeric" pattern="[0-9]{6}"
          autoComplete="one-time-code" maxLength={6} aria-describedby={sent ? 'registration-otp-status' : undefined} required/>
      </label>
      {sent && <small id="registration-otp-status" role="status">{t("Kiểm tra tin nhắn {0}. Mã có hiệu lực trong 5 phút.", otpChannelLabels[sent])}</small>}
      {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    </> : <p className="notice" role="status">{t("Kênh gửi mã OTP chưa sẵn sàng.")}</p>)}
    <label className="access-field">{t("Số CCCD")}
      <input name="citizenId" inputMode="numeric" autoComplete="off" pattern="[0-9]{12}" maxLength={12}
        title={t("Số CCCD phải có đúng 12 chữ số.")} required/>
    </label>
    <label className="access-field">{t("Ngày cấp CCCD")}
      <input name="issuedOn" type="date" max={vietnamLocalTime().slice(0, 10)} autoComplete="off" required/>
    </label>
  </>;
}

function registrationIdentity(form: FormData) {
  return { phone: value(form, 'phone'), citizenId: value(form, 'citizenId'), issuedOn: value(form, 'issuedOn'), otp: value(form, 'otp') || undefined };
}

async function signIn(identifier: string, password: string) {
  const account = identifier.includes('@') ? { email: identifier } :
    /^[a-z]/i.test(identifier) ? { username: identifier } : { phone: identifier };
  const session = await api<{ accessToken: string }>('/auth/login', 'POST', { ...account, password });
  setToken(session.accessToken);
}

function useAuthSubmit() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const active = useRef(false);

  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  const run = useCallback(async (action: () => Promise<void>) => {
    if (active.current || retryAt > Date.now()) return;
    active.current = true;
    setPending(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Chưa kết nối được dịch vụ. Vui lòng thử lại.');
      if (cause instanceof ApiError && cause.retryAfterSeconds) setRetryAt(Date.now() + cause.retryAfterSeconds * 1000);
    } finally {
      active.current = false;
      setPending(false);
    }
  }, [retryAt]);

  return { run, pending, error, coolingDown: retryAt > 0,
    wait: (seconds: number) => setRetryAt(Date.now() + seconds * 1000), clearError: () => setError('') };
}

function AccessSubmit({ pending, coolingDown, label, working }: {
  pending: boolean; coolingDown: boolean; label: string; working: string;
}) {
  const { t } = useLanguage();
  return <button className="button access-submit" disabled={pending || coolingDown}>
    {pending ? working : coolingDown ? t("Vui lòng chờ…") : label}
    {pending ? <LoaderCircle className="access-spinner" size={18} aria-hidden="true"/> : <ArrowRight size={18} aria-hidden="true"/>}
  </button>;
}

function loginDestination() {
  const next = new URLSearchParams(window.location.search).get('next');
  if (!next || !/^\/dashboard(?:[/?#]|$)/.test(next)) return '/dashboard';
  const target = new URL(next, window.location.origin);
  if (target.origin !== window.location.origin || !/^\/dashboard(?:\/|$)/.test(target.pathname)) return '/dashboard';
  return target.pathname + target.search + target.hash;
}

function useWorkspaceEntry() {
  const router = useRouter();
  const [entering, startEntry] = useTransition();
  const enter = useCallback(async (destination: string) => {
    router.prefetch(destination);
    await prepareWorkspace();
    startEntry(() => router.replace(destination));
  }, [router]);
  return { enter, entering };
}

export function CustomerLogin() {
  const { t } = useLanguage();
  const { run, error, pending, coolingDown } = useAuthSubmit();
  const { enter, entering } = useWorkspaceEntry();
  const socialReturn = useRef(false);
  const busy = pending || entering;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const provider = socialProviders.find(item => params.get(item) === 'connected');
    if (socialReturn.current || !provider) return;
    socialReturn.current = true;
    void run(async () => {
      if (!await restore()) throw new ApiError(401, socialMessages[provider].failed);
      await enter(loginDestination());
    });
  }, [enter, run]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const identifier = value(form, 'identifier');
    const password = String(form.get('password'));
    void run(async () => {
      await signIn(identifier, password);
      const field = element.elements.namedItem('password');
      if (field instanceof HTMLInputElement) field.value = '';
      await enter(loginDestination());
    });
  }

  return <AuthScene interactive back title={t("Đăng nhập")} description={t("Vào cửa hàng của bạn trên JUEE POS.")}>
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    <form className="access-form" method="post" onSubmit={submit}>
      <fieldset disabled={busy} aria-busy={busy}>
        <label className="access-field">{t("Số điện thoại, email hoặc tên đăng nhập quầy")}<input name="identifier" autoComplete="username"
          autoCapitalize="none" spellCheck={false} maxLength={254} placeholder={t("09xx xxx xxx hoặc quay01")} required/></label>
        <PasswordField name="password" label={t("Mật khẩu")}/>
        <div className="access-help">
          <Link href={accountWebsite + '/forgot-password'}>{t("Quên mật khẩu?")}</Link>
          <Link href={accountWebsite + '/verify-email'}>{t("Xác minh email")}</Link>
        </div>
      </fieldset>
      <AccessSubmit pending={busy} coolingDown={coolingDown} label={t("Đăng nhập")} working={t("Đang đăng nhập…")}/>
    </form>
    {!desktop && <SocialAccess from="login"/>}
    <p className="access-footer">{t("Chưa có tài khoản?")} <Link href="/register">{t("Đăng ký")}</Link></p>
  </AuthScene>;
}

export function CustomerRegister() {
  const { t } = useLanguage();
  const { run, error, pending, coolingDown } = useAuthSubmit();
  const { enter, entering } = useWorkspaceEntry();
  const busy = pending || entering;
  const [confirmationError, setConfirmationError] = useState(false);
  const [created, setCreated] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const name = String(form.get('name')).trim();
    const identity = registrationIdentity(form);
    const password = String(form.get('password'));
    if (form.get('confirm') !== password) {
      setConfirmationError(true);
      element.querySelector<HTMLInputElement>('#confirm')?.focus();
      return;
    }
    void run(async () => {
      await api('/auth/register', 'POST', { ...identity, name, password });
      element.reset();
      try {
        await signIn(identity.phone, password);
        await enter('/dashboard');
      } catch (cause) {
        setCreated(true);
        throw cause;
      }
    });
  }

  return <AuthScene interactive title={t("Tạo tài khoản")} description={t("Nhập số điện thoại, số CCCD và ngày cấp để đăng ký.")}>
    {created && <p className="success access-feedback" role="status">{t("Đã tạo tài khoản.")}</p>}
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    {desktop && <p className="access-note">{t("Cần Internet để tạo tài khoản JUEE POS trên cloud.")}</p>}
    {!created && !desktop && <SocialAccess from="register"/>}
    {created ? <Link className="button access-submit" href="/login">{t("Đến trang đăng nhập")} <ArrowRight size={18} aria-hidden="true"/></Link> :
      <form className="access-form" method="post" onSubmit={submit}>
        <fieldset disabled={busy} aria-busy={busy}>
          <label className="access-field">{t("Họ và tên")}<input name="name" autoComplete="name" maxLength={120} placeholder="Nguyễn Văn An"
            pattern={'.*\\S.*'} title={t("Nhập họ và tên.")} required/></label>
          <RegistrationIdentityFields/>
          <PasswordField name="password" label={t("Mật khẩu")} registering hint={t("Ít nhất 12 ký tự.")}
            onInput={() => setConfirmationError(false)}/>
          <PasswordField name="confirm" label={t("Nhập lại mật khẩu")} registering invalid={confirmationError}
            onInput={() => setConfirmationError(false)}/>
        </fieldset>
        <AccessSubmit pending={busy} coolingDown={coolingDown} label={t("Đăng ký")} working={t("Đang tạo tài khoản…")}/>
      </form>}
    {!created && <p className="access-footer">{t("Đã có tài khoản?")} <Link href="/login">{t("Đăng nhập")}</Link></p>}
  </AuthScene>;
}

export function SocialRegistration({ provider }: { provider: SocialProvider }) {
  const { t } = useLanguage();
  const { run, pending, error, coolingDown } = useAuthSubmit();
  const { enter, entering } = useWorkspaceEntry();
  const busy = pending || entering;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const identity = registrationIdentity(new FormData(element));
    void run(async () => {
      const { destination } = await api<{ destination: string }>(`/auth/${provider}/register`, 'POST', identity);
      element.reset();
      if (!await restore()) throw new ApiError(401, socialMessages[provider].failed);
      await enter(destination);
    });
  }

  return <AuthScene interactive title={t(socialLabels[provider].finish)} description={t("Nhập số điện thoại, số CCCD và ngày cấp để đăng ký.")}>
    {error && <p className="error access-feedback" role="alert">{t(error)}</p>}
    <form className="access-form" method="post" onSubmit={submit}>
      <fieldset disabled={busy} aria-busy={busy}><RegistrationIdentityFields/></fieldset>
      <AccessSubmit pending={busy} coolingDown={coolingDown} label={t("Tạo tài khoản")} working={t("Đang tạo tài khoản…")}/>
    </form>
    <p className="access-footer"><Link href="/register">{t("Về đăng ký")}</Link></p>
  </AuthScene>;
}
