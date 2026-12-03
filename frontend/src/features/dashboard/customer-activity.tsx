'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, X } from 'lucide-react';
import { api } from '@/services/api-client';
import { useLanguage } from '@/i18n/language';
import { dashboardHref } from './navigation';

type View = 'service' | 'kitchen';
type Arrival = { id: string; type: 'booking.created' | 'order.qr.created' | 'order.qr.kitchen'; resourceId: string };
type Activity = { events: Arrival[]; pendingBookings: number };
const labels = {
  'booking.created': 'Có yêu cầu đặt trước mới',
  'order.qr.created': 'Có món gọi qua QR',
  'order.qr.kitchen': 'Có món QR mới vào bếp',
} as const;
const preferenceKey = 'juee:customer-alert-sound';

function chime(context: AudioContext) {
  const start = context.currentTime + 0.015;
  [740, 990, 1180].forEach((frequency, index) => {
    const at = start + index * 0.16;
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.38, at + 0.025);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.23);
    tone.connect(volume).connect(context.destination);
    tone.start(at);
    tone.stop(at + 0.24);
  });
}

export function useCustomerActivity(root: string, view: View, enabled: boolean) {
  const { t } = useLanguage();
  const client = useQueryClient();
  const [soundOn, setSoundOn] = useState(true);
  const [soundReady, setSoundReady] = useState(false);
  const query = useQuery({
    queryKey: ['business', root, '/customer-activity', view],
    queryFn: () => api<Activity>(`${root}/customer-activity?view=${view}`),
    enabled, refetchInterval: 5000, refetchIntervalInBackground: soundOn,
  });
  const scope = `${root}:${view}`;
  const seen = useRef<{ scope: string; ids: Set<string> }>(undefined);
  const audio = useRef<AudioContext>(undefined);
  const pendingSound = useRef(false);
  const preference = useRef(true);
  const [soundError, setSoundError] = useState(false);
  const [alert, setAlert] = useState<{ scope: string; events: Arrival[] }>();

  const unlockSound = useCallback(async (preview = false, allowCreate = true) => {
    if (!preference.current || (!allowCreate && !audio.current)) return;
    try {
      const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Audio) throw new Error('Audio is unavailable');
      const context = audio.current ??= new Audio();
      if (context.state !== 'running') {
        setSoundReady(false);
        await context.resume();
      }
      if (audio.current !== context || !preference.current) return;
      if (context.state === 'running') {
        setSoundReady(true);
        setSoundError(false);
        if (pendingSound.current || preview) chime(context);
        pendingSound.current = false;
      } else if (preview) setSoundError(true);
    } catch {
      if (preview) setSoundError(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !query.data) return;
    const previous = seen.current;
    seen.current = { scope, ids: new Set(query.data.events.map(event => event.id)) };
    if (previous?.scope !== scope) return;
    const fresh = query.data.events.filter(event => !previous.ids.has(event.id));
    if (!fresh.length) return;
    if (fresh.some(event => event.type === 'order.qr.created')) {
      void client.invalidateQueries({ queryKey: ['business', root, '/tables'], exact: true });
    }
    const latestByType = new Map(fresh.reverse().map(event => [event.type, event]));
    setAlert({ scope, events: [...latestByType.values()] });
    if (!preference.current) return;
    pendingSound.current = true;
    void unlockSound(false, false);
  }, [client, enabled, query.data, root, scope, unlockSound]);

  useEffect(() => {
    if (!alert) return;
    const timer = window.setTimeout(() => setAlert(undefined), 12000);
    return () => window.clearTimeout(timer);
  }, [alert]);

  useEffect(() => {
    try { preference.current = window.localStorage.getItem(preferenceKey) !== 'off'; } catch {}
    setSoundOn(preference.current);
    return () => {
      const context = audio.current;
      audio.current = undefined;
      void context?.close().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    pendingSound.current = false;
  }, [scope]);

  useEffect(() => {
    if (!enabled || !soundOn) return;
    const activate = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.customer-alert-control')) return;
      if (audio.current?.state !== 'running') void unlockSound();
    };
    if (navigator.userActivation?.hasBeenActive) void unlockSound();
    window.addEventListener('click', activate, true);
    window.addEventListener('keydown', activate, true);
    return () => {
      window.removeEventListener('click', activate, true);
      window.removeEventListener('keydown', activate, true);
    };
  }, [enabled, soundOn, unlockSound]);

  function toggleSound() {
    setSoundError(false);
    const next = !(soundOn && audio.current?.state === 'running');
    preference.current = next;
    setSoundOn(next);
    try { window.localStorage.setItem(preferenceKey, next ? 'on' : 'off'); } catch {}
    if (next) void unlockSound(true);
    else pendingSound.current = false;
  }

  const canRing = soundOn && soundReady;
  const toggleLabel = t(canRing ? 'Tắt chuông thông báo' : 'Bật chuông thông báo');
  const control = enabled && <button className="desk-icon customer-alert-control" type="button" aria-label={toggleLabel}
    title={toggleLabel} aria-pressed={canRing} onClick={toggleSound}>
    {canRing ? <Bell size={18} aria-hidden="true"/> : <BellOff size={18} aria-hidden="true"/>}
  </button>;
  const notice = enabled && (alert?.scope === scope || soundError) && <div className="customer-alerts" role="status">
    {soundError && <div className="customer-alert"><span>{t("Trình duyệt chưa bật được tiếng thông báo.")}</span>
      <button className="icon" type="button" aria-label={t("Đóng")} onClick={() => setSoundError(false)}><X size={16} aria-hidden="true"/></button>
    </div>}
    {alert?.scope === scope && alert.events.map(event => {
      const href = event.type === 'booking.created' ? dashboardHref('table-bookings') : event.type === 'order.qr.kitchen' ? dashboardHref('kitchen') :
        `${dashboardHref('tables')}?session=${encodeURIComponent(event.resourceId)}`;
      return <div className="customer-alert" key={event.id}><Bell size={17} aria-hidden="true"/>
        <Link href={href} onClick={() => setAlert(undefined)}>{t(labels[event.type])}</Link>
        <button className="icon" type="button" aria-label={t("Đóng")} onClick={() => setAlert(undefined)}><X size={16} aria-hidden="true"/></button>
      </div>;
    })}
  </div>;
  return { control, notice, pendingBookings: query.data?.pendingBookings ?? 0 };
}
