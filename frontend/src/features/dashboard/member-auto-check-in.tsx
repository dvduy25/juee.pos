'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useAction, useBusiness } from '@/hooks/use-business';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, identifyMemberFace, memberFaceTemplate } from '@/lib/member-face';
import { api, apiBlob, ApiError } from '@/services/api-client';
import type { Visit } from './members';

type GalleryMember = { id: string; name: string; photoVersion: string };
type FaceProfile = GalleryMember & { embedding: number[] };

async function loadTemplate(root: string, member: GalleryMember, signal: AbortSignal) {
  const url = URL.createObjectURL(await apiBlob(`${root}/members/${member.id}/photo`));
  try {
    signal.throwIfAborted();
    const image = new Image();
    image.src = url;
    if (!await image.decode().then(() => true, () => false)) return;
    signal.throwIfAborted();
    const frame = captureMemberFace(image);
    if (frame) return memberFaceTemplate(frame);
  } finally { URL.revokeObjectURL(url); }
}

function useFaceGallery(enabled: boolean) {
  const { root } = useBusiness();
  const known = useRef(new Map<string, { version: string; embedding?: number[] }>());
  return useQuery({
    queryKey: ['member-face-gallery', root],
    enabled, gcTime: 0, refetchInterval: 90_000, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const profiles: FaceProfile[] = [];
      const latest = new Map<string, { version: string; embedding?: number[] }>();
      let after = '';
      for (;;) {
        signal.throwIfAborted();
        const page = await api<GalleryMember[]>(`${root}/member-face-gallery${after ? `?after=${after}` : ''}`);
        for (const member of page) {
          signal.throwIfAborted();
          const cached = known.current.get(member.id);
          const embedding = cached?.version === member.photoVersion ? cached.embedding : await loadTemplate(root, member, signal).catch(error => {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
            return undefined;
          });
          latest.set(member.id, { version: member.photoVersion, embedding });
          if (embedding) profiles.push({ ...member, embedding });
        }
        if (page.length < 50) break;
        after = page[page.length - 1].id;
      }
      signal.throwIfAborted();
      known.current = latest;
      return profiles;
    },
  });
}

export function MemberAutoCheckIn({ paused, onCheckedIn }: { paused: boolean; onCheckedIn: (visit: Visit) => void }) {
  const { t } = useLanguage();
  const { preview, status, start, stop } = useMemberCamera();
  const action = useAction();
  const gallery = useFaceGallery(status === 'ready' && !paused);
  const [name, setName] = useState('');
  const [scanError, setScanError] = useState(false);
  const recent = useRef(new Map<string, number>());
  const current = useRef({ profiles: gallery.data, send: action.send, onCheckedIn });
  current.current = { profiles: gallery.data, send: action.send, onCheckedIn };
  const ready = !paused && status === 'ready' && !gallery.error && !!gallery.data?.length;

  useEffect(() => {
    if (paused) stop();
    else start();
    return stop;
  }, [paused, start, stop]);

  useEffect(() => {
    if (paused || status !== 'ready') return;
    let closed = false;
    let lock: WakeLockSentinel | undefined;
    async function keepAwake() {
      if (document.visibilityState !== 'visible' || !navigator.wakeLock || (lock && !lock.released)) return;
      const next = await navigator.wakeLock.request('screen').catch(() => undefined);
      if (closed) await next?.release().catch(() => undefined);
      else lock = next;
    }
    void keepAwake();
    document.addEventListener('visibilitychange', keepAwake);
    return () => { closed = true; document.removeEventListener('visibilitychange', keepAwake); void lock?.release().catch(() => undefined); };
  }, [paused, status]);

  useEffect(() => {
    if (!ready) return;
    let closed = false;
    let timer: number;
    let candidate = '';
    let displayed = '';
    let missed = 0;
    async function scan() {
      try {
        const video = preview.current;
        const profiles = current.current.profiles;
        if (!video?.srcObject || !profiles || document.visibilityState !== 'visible') return;
        const stream = video.srcObject;
        const frame = captureMemberFace(video);
        if (!frame) return;
        const match = await identifyMemberFace(frame, profiles);
        if (closed || video.srcObject !== stream || profiles !== current.current.profiles) return;
        setScanError(false);
        if (!match) {
          candidate = '';
          if (++missed >= 2 && displayed) { displayed = ''; setName(''); }
          return;
        }
        missed = 0;
        if (candidate !== match.id) { candidate = match.id; return; }
        if (displayed === match.id) return;
        displayed = match.id;
        setName(match.name);
        const now = Date.now();
        for (const [id, until] of recent.current) if (until <= now) recent.current.delete(id);
        if (recent.current.has(match.id)) return;
        recent.current.set(match.id, now + 60_000);
        const visit = await current.current.send<Visit>(`/members/${match.id}/face-check-in`, { photoVersion: match.photoVersion },
          { idempotent: true, message: 'Đã ghi nhận check-in.' });
        if (visit && !closed) current.current.onCheckedIn(visit);
      } catch {
        if (!closed) setScanError(true);
      } finally {
        if (!closed) timer = window.setTimeout(scan, 850);
      }
    }
    void scan();
    return () => { closed = true; window.clearTimeout(timer); setName(''); };
  }, [preview, ready]);

  return <div className="member-auto-check-in">
    <div className="member-face-image member-photo-camera-preview">
      <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={paused}/>
      {(paused || status !== 'ready') && <Camera size={32} aria-hidden="true"/>}
      {ready && name && <strong className="member-auto-camera-name" role="status">{name}</strong>}
    </div>
    {paused ? <p className="muted">{t('Camera tự check-in đang tạm dừng.')}</p> : <>
      {status === 'opening' && <p className="muted" role="status">{t('Đang mở camera…')}</p>}
      {status === 'ready' && gallery.isLoading && <p className="muted" role="status">{t('Đang chuẩn bị ảnh hồ sơ để nhận diện…')}</p>}
      {ready && !name && <p className="muted">{t('Mời từng hội viên nhìn thẳng vào camera để tự check-in.')}</p>}
      {status === 'ready' && gallery.isSuccess && !gallery.data.length && <p className="notice">{t('Chưa có ảnh hội viên phù hợp để tự check-in.')}</p>}
      {(status === 'error' || status === 'idle') && <button type="button" className="plain" onClick={start}>{t('Mở camera')}</button>}
      {status === 'error' && <p className="error" role="alert">{t('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.')}</p>}
      {scanError && <p className="error" role="alert">{t('Chưa thể quét mặt. Hãy thử lại.')}</p>}
      <State query={{ isLoading: false, error: gallery.error }}/>
      {action.feedback}
    </>}
  </div>;
}
