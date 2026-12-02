'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BusinessDialog } from '@/components/business-dialog';
import { State } from '@/components/business-ui';
import { useLanguage } from '@/i18n/language';
import { submit, value } from '@/lib/format';
import { api } from '@/services/api-client';

type Merchant = { code: string; environment: 'SANDBOX' | 'PRODUCTION' };
type Settings = { merchant: Merchant | null; sandboxAllowed: boolean; ipnUrl?: string; returnUrl?: string };

export function VnpaySettings({ path, branch, close }: { path: string; branch: string; close: () => void }) {
  const { t } = useLanguage();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const query = useQuery({ queryKey: ['vnpay-settings', path], queryFn: () => api<Settings>(path) });
  const data = query.data;
  const merchant = data?.merchant;

  async function save(credentials: (Merchant & { secret: string }) | null) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await api(path, credentials ? 'PUT' : 'DELETE', credentials ?? undefined);
      setEditing(false);
      await query.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể lưu thay đổi.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return <BusinessDialog title={`VNPAY · ${branch}`} close={close} pending={pending}>
    <State query={query}/>
    {data && <>
      {data.ipnUrl && <label>{t("URL nhận kết quả (IPN)")}<input value={data.ipnUrl} readOnly onFocus={event => event.target.select()}/></label>}
      {data.returnUrl && <label>{t("URL khách quay lại")}<input value={data.returnUrl} readOnly onFocus={event => event.target.select()}/></label>}
      <p className="muted">{t(data.ipnUrl ? "Khai báo các địa chỉ trên với VNPAY và dùng thông tin Merchant do VNPAY cấp." :
        "Máy chủ chưa có địa chỉ nhận kết quả từ VNPAY.")}</p>
      {merchant && <div className="list-row"><span>{t("Đã liên kết")}</span><strong>{merchant.code} · {t(merchant.environment === 'SANDBOX' ? "Thử nghiệm" : "Thanh toán thật")}</strong></div>}
      {editing ? <form onSubmit={event => submit(event, (form, element) => {
        const secret = value(form, 'secret');
        const code = value(form, 'code').toUpperCase();
        const environment = value(form, 'environment') === 'SANDBOX' ? 'SANDBOX' : 'PRODUCTION';
        const password = element.querySelector<HTMLInputElement>('input[name="secret"]');
        if (password) password.value = '';
        void save({ code, secret, environment });
      })}>
        <label>{t("Mã Merchant (vnp_TmnCode)")}<input name="code" autoCapitalize="characters" pattern="[A-Za-z0-9]{8}" maxLength={8}
          defaultValue={merchant?.code} required/></label>
        <label>{t("Khóa bí mật (vnp_HashSecret)")}<input type="password" name="secret" minLength={16} maxLength={128} autoComplete="new-password" required/></label>
        <label>{t("Môi trường thanh toán")}<select name="environment" defaultValue={merchant?.environment ?? (data.sandboxAllowed ? 'SANDBOX' : 'PRODUCTION')}>
          <option value="PRODUCTION">{t("Thanh toán thật")}</option>
          {data.sandboxAllowed && <option value="SANDBOX">{t("Thử nghiệm")}</option>}
        </select></label>
        <div className="actions"><button className="button" disabled={pending}>{t("Lưu liên kết VNPAY")}</button>
          <button type="button" className="plain" onClick={() => { setError(''); setEditing(false); }} disabled={pending}>{t("Hủy")}</button></div>
      </form> : <div className="actions">
        <button type="button" className="button" disabled={!data.ipnUrl || pending} onClick={() => { setError(''); setEditing(true); }}>
          {t(merchant ? "Đổi tài khoản VNPAY" : "Liên kết VNPAY")}</button>
        {merchant && <button type="button" className="plain" disabled={pending} onClick={() => void save(null)}>{t("Ngắt liên kết VNPAY")}</button>}
      </div>}
      {error && <p className="error" role="alert">{t(error)}</p>}
    </>}
  </BusinessDialog>;
}
