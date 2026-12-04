'use client';

import { useLanguage } from '@/i18n/language';
import { useSyncExternalStore } from 'react';
import { Printer } from 'lucide-react';
import { useBusiness } from '@/hooks/use-business';

const preferenceChanged = 'juee:receipt-print';
const localValues = new Map<string, string>();
type PrintKind = 'receipt' | 'ticket';
const printScope = (scope: string, kind: PrintKind) => kind === 'ticket' ? `${scope}:ticket` : scope;
const preferenceKey = (scope: string, kind: PrintKind) => `juee-receipt-print:${printScope(scope, kind)}`;

function read(key: string) {
  if (localValues.has(key)) return localValues.get(key);
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
    localValues.delete(key);
  } catch { localValues.set(key, value); }
}

function subscribe(listener: () => void) {
  window.addEventListener(preferenceChanged, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(preferenceChanged, listener);
    window.removeEventListener('storage', listener);
  };
}

export function AutoPrintSwitch({ kind = 'receipt', disabled = false }: { kind?: PrintKind; disabled?: boolean } = {}) {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const key = preferenceKey(root, kind);
  const enabled = useSyncExternalStore(subscribe, () => read(key) === 'on', () => false);
  return <label className="option-switch no-print">
    <Printer size={17} aria-hidden="true"/>
    <span>{t(kind === 'ticket' ? "Tự động in vé" : "Tự động in hóa đơn")}</span>
    <input type="checkbox" role="switch" checked={enabled} disabled={disabled} onChange={event => {
      write(key, event.currentTarget.checked ? 'on' : 'off');
      window.dispatchEvent(new Event(preferenceChanged));
    }}/>
    <span className="option-switch-track" aria-hidden="true"/>
  </label>;
}

export async function printPaidReceipt(scope: string, billId: string, print: () => Promise<void>, kind: PrintKind = 'receipt') {
  const key = preferenceKey(scope, kind);
  if (read(key) !== 'on') return;
  const historyKey = `juee-receipt-printed:${printScope(scope, kind)}`;
  async function printOnce() {
    if (read(key) !== 'on') return;
    const printed = (read(historyKey) ?? '').split(',').filter(Boolean);
    if (printed.includes(billId)) return;
    await print();
    write(historyKey, [...printed.slice(-99), billId].join(','));
  }
  if (navigator.locks) await navigator.locks.request(historyKey, printOnce);
  else await printOnce();
}
