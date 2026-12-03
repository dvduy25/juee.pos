'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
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

function chime(context: AudioContext) {
  if (context.state !== 'running') return;
  const start = context.currentTime + 0.015;
  [660, 880].forEach((frequency, index) => {
    const at = start + index * 0.145;
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.2, at + 0.025);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.23);
    tone.connect(volume).connect(context.destination);
    tone.start(at);
    tone.stop(at + 0.24);
  });
}

export function useCustomerActivity(root: string, view: View, enabled: boolean) {
  const { t } = useLanguage();
  const [soundOn, setSoundOn] = useState(false);
  const query = useQuery({
    queryKey: ['business', root, '/customer-activity', view],
    queryFn: () => api<Activity>(`${root}/customer-activity?view=${view}`),
    enabled, refetchInterval: 5000, refetchIntervalInBackground: soundOn,
  });
  const scope = `${root}:${view}`;
  const seen = useRef<{ scope: string; ids: Set<string> }>(undefined);
  const audio = useRef<AudioContext>(undefined);
  const [soundError, setSoundError] = useState(false);
  const [alert, setAlert] = useState<{ scope: string; events: Arrival[] }>();

  useEffect(() => {
    if (!enabled || !query.data) return;
    const previous = seen.current;
    seen.current = { scope, ids: new Set(query.data.events.map(event => event.id)) };
    if (previous?.scope !== scope) return;
    const fresh = query.data.events.filter(event => !previous.ids.has(event.id));
    if (!fresh.length) return;
    const latestByType = new Map(fresh.reverse().map(event => [event.type, event]));
    setAlert({ scope, events: [...latestByType.values()] });
    if (soundOn && audio.current) chime(audio.current);
  }, [enabled, query.data, scope, soundOn]);

  useEffect(() => {
    if (!alert) return;
    const timer = window.setTimeout(() => setAlert(undefined), 12000);
    return () => window.clearTimeout(timer);
  }, [alert]);

  useEffect(() => () => { void audio.current?.close().catch(() => undefined); }, []);

  async function toggleSound() {
    setSoundError(false);
    if (soundOn) {
      setSoundOn(false);
      return;
    }
    try {
      const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Audio) throw new Error('Audio is unavailable');
      const context = audio.current ??= new Audio();
      await context.resume();
      setSoundOn(context.state === 'running');
      if (context.state === 'running') chime(context);
      else setSoundError(true);
    } catch { setSoundError(true); }
  }

  const toggleLabel = t(soundOn ? 'Tắt chuông thông báo' : 'Bật chuông thông báo');
  const control = enabled && <button className="desk-icon customer-alert-control" type="button" aria-label={toggleLabel}
    title={toggleLabel} aria-pressed={soundOn} onClick={() => void toggleSound()}>
    {soundOn ? <Bell size={18} aria-hidden="true"/> : <BellOff size={18} aria-hidden="true"/>}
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
