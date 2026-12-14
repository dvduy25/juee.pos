'use client';

import { useLanguage } from '@/i18n/language';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useRef, useState } from 'react';
import type { Branch, Membership, WorkspaceMode } from '@/types/business';
import { api, requestKey } from '@/services/api-client';

export type CompanySelection = { businesses: Membership[]; selectBusiness: (id: string) => void; selectBranch: (id: string, destination?: string) => void };
export const BusinessContext = createContext<{ tenantId: string; branch: Branch; branches: Branch[]; membership: Membership; role: string;
  root: string; mode: WorkspaceMode; staffMode: boolean; active: boolean;
  previewAlert?: () => void;
  company?: CompanySelection & { membership: Membership; createBusiness?: () => void } } | null>(null);
export function useBusiness() {
  const value = useContext(BusinessContext);
  if (!value) throw new Error('Branch context missing');
  return value;
}

export function useData<T>(path: string, interval?: number, enabled = true) {
  const { root } = useBusiness();
  return useQuery({ queryKey: ['business', root, path], queryFn: () => api<T>(root + path), enabled, refetchInterval: interval });
}

export function useAction() {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const keys = useRef(new Map<string, string>());
  const uploadKeys = useRef(new WeakMap<File, string>());
  const active = useRef(false);

  function clearFeedback() {
    setError('');
    setNotice('');
  }

  async function send<T = unknown>(path: string, data: unknown, options: {
    method?: string; idempotent?: boolean; message?: string; reset?: HTMLFormElement; absolute?: boolean;
  } = {}): Promise<T | undefined> {
    if (active.current) return;
    active.current = true; setPending(true); clearFeedback();
    let signature: string | undefined;
    let key: string | undefined;
    try {
      if (options.idempotent) {
        const payload = data instanceof FormData ? Array.from(data.entries(), ([name, entry]) => {
          if (typeof entry === 'string') return [name, entry];
          let uploadKey = uploadKeys.current.get(entry);
          if (!uploadKey) {
            uploadKey = requestKey();
            uploadKeys.current.set(entry, uploadKey);
          }
          return [name, { uploadKey }];
        }) : data;
        signature = JSON.stringify([path, payload]);
        key = keys.current.get(signature) ?? requestKey();
        keys.current.set(signature, key);
      }
      const result = await api<T>((options.absolute ? '' : root) + path, options.method ?? 'POST', data, key ? { 'Idempotency-Key': key } : undefined);
      if (signature) keys.current.delete(signature);
      options.reset?.reset();
      setNotice(options.message ?? 'Đã lưu.');
      await client.invalidateQueries({ queryKey: ['business', root] });
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Yêu cầu chưa thành công.');
    } finally { active.current = false; setPending(false); }
  }

  return { send, pending, clearFeedback, feedback: <>{error && <p className="error" role="alert">{t(error)}</p>}{notice && <p className="success" role="status">{t(notice)}</p>}</> };
}

