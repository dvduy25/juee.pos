'use client';

import { useLanguage } from '@/i18n/language';
import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';

type Address = { label: string; latitude: number; longitude: number };
type AddressFeature = { geometry?: { coordinates?: unknown }; properties?: Record<string, unknown> };

function readAddresses(payload: { features?: AddressFeature[] } | null): Address[] {
  if (!Array.isArray(payload?.features)) throw new Error('Invalid address results');
  return payload.features.slice(0, 5).flatMap(feature => {
    const coordinates = feature?.geometry?.coordinates;
    if (!Array.isArray(coordinates)) return [];
    const [longitude, latitude] = coordinates;
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 85 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return [];
    const properties = feature.properties;
    const text = (key: string) => typeof properties?.[key] === 'string' ? properties[key].trim() : '';
    const street = [text('housenumber'), text('street')].filter(Boolean).join(' ');
    const label = [...new Set([text('name'), street, text('district'), text('city') || text('county'), text('state'), text('country')].filter(Boolean))].join(', ');
    return label ? [{ label, latitude, longitude }] : [];
  });
}

export function BranchAddressSearch({ onSelect }: { onSelect: (address: Address) => void }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Address[]>();
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const active = useRef<AbortController>(null);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function search() {
    const address = query.trim();
    if (active.current || address.length < 3) return;
    const request = new AbortController();
    active.current = request;
    setStatus('loading'); setResults(undefined);
    const timeout = window.setTimeout(() => request.abort(), 9000);
    try {
      const params = new URLSearchParams({ q: address, limit: '5' });
      const response = await fetch(`https://photon.komoot.io/api/?${params}`, { signal: request.signal, credentials: 'omit' });
      if (!response.ok) throw new Error('Address search failed');
      const matches = readAddresses(await response.json());
      if (active.current === request) { setResults(matches); setStatus('idle'); }
    } catch {
      if (active.current === request) setStatus('error');
    } finally {
      window.clearTimeout(timeout);
      if (active.current === request) active.current = null;
    }
  }

  return <div className="branch-address-search">
    <div className="branch-address-search-controls">
      <label>{t('Nhập địa chỉ')}<input type="search" value={query} maxLength={160} autoComplete="off" enterKeyHint="search"
        placeholder={t('Số nhà, tên đường, quận hoặc tỉnh')}
        onChange={event => {
          active.current?.abort(); active.current = null;
          setQuery(event.target.value); setResults(undefined); setStatus('idle');
        }} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault(); void search();
        }}/></label>
      <button className="plain" type="button" disabled={status === 'loading' || query.trim().length < 3} onClick={() => void search()}>
        <Search size={17} aria-hidden="true"/> {t(status === 'loading' ? 'Đang tìm…' : 'Tìm địa chỉ')}
      </button>
    </div>
    {status === 'error' && <p className="error" role="alert">{t('Chưa tìm được địa chỉ. Hãy thử lại hoặc chạm trực tiếp trên bản đồ.')}</p>}
    {results?.length === 0 && <p className="muted" role="status">{t('Không thấy địa chỉ phù hợp. Hãy thử thêm tên phường, quận hoặc tỉnh.')}</p>}
    {!!results?.length && <ul className="branch-address-results" aria-label={t('Kết quả tìm địa chỉ')}>
      {results.map(result => <li key={JSON.stringify([result.latitude, result.longitude, result.label])}>
        <button type="button" className="plain" onClick={() => { onSelect(result); setQuery(result.label); setResults(undefined); }}>{result.label}</button>
      </li>)}
    </ul>}
  </div>;
}
