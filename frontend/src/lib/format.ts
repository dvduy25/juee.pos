import type { FormEvent } from 'react';

export const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
export const date = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
export const vietnamLocalTime = (value: string | number = Date.now()) =>
  new Date(new Date(value).getTime() + 7 * 3600000).toISOString().slice(0, 16);
export const vietnamDateTimeInput = (value: string) => value.length === 16 ? `${value}:00+07:00` : `${value}+07:00`;
export const value = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
export const amount = (form: FormData, name: string) => Number(value(form, name));

export function maskAccountEmail(email: string) {
  function mask(value: string, visible: number) {
    const characters = Array.from(value);
    return characters.slice(0, Math.min(visible, Math.max(0, characters.length - 1))).join('') + '•••';
  }

  const separator = email.lastIndexOf('@');
  if (separator < 1) return mask(email, 2);
  const domain = email.slice(separator + 1);
  const suffix = domain.lastIndexOf('.');
  return mask(email.slice(0, separator), 2) + '@' +
    (suffix > 0 ? mask(domain.slice(0, suffix), 1) + domain.slice(suffix) : mask(domain, 1));
}

export function maskAccountContact({ email, phone }: { email?: string; phone?: string }) {
  if (email) return maskAccountEmail(email);
  const local = phone?.replace(/^\+84/, '0');
  return local ? `${local.slice(0, 2)}•••${local.slice(-3)}` : '';
}

export async function printReceipt() {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
  window.print();
}


export function submit(event: FormEvent<HTMLFormElement>, run: (form: FormData, element: HTMLFormElement) => void) {
  event.preventDefault();
  run(new FormData(event.currentTarget), event.currentTarget);
}

