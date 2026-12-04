'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useAction, useBusiness } from '@/hooks/use-business';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, identifyMemberFace, loadFaceEngine, memberFaceTemplate, type FaceIdentification } from '@/lib/member-face';
import { api, apiBlob, ApiError } from '@/services/api-client';
import { MemberPhoto } from './member-photo';
import type { Visit } from './members';

type GalleryMember = { id: string; name: string; photoVersion: string };
type Descriptor = NonNullable<Awaited<ReturnType<typeof memberFaceTemplate>>>;
type FaceProfile = GalleryMember & { descriptor: Descriptor };
type Recognition = { profile: FaceProfile; status: 'review' | 'saving' | 'saved' | 'retry' | 'recent' };
type ScanHint = FaceIdentification<FaceProfile>['status'] | 'waiting';
const scanHints: Partial<Record<ScanHint, string>> = {
  'no-face': 'Đưa mặt vào giữa khung và nhìn thẳng vào camera.',
  'multiple-faces': 'Mời từng hội viên đứng trước camera để check-in.',
  unmatched: 'Chưa khớp ảnh hồ sơ. Hãy nhìn thẳng vào camera ở nơi đủ sáng.',
  ambiguous: 'Có nhiều ảnh hồ sơ tương tự. Hãy chọn hội viên để xác nhận.',
};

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
  const known = useRef(new Map<string, { version: string; descriptor?: Descriptor }>());
  return useQuery({
    queryKey: ['member-face-gallery', root],
    enabled, gcTime: 0, refetchInterval: 90_000, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const profiles: FaceProfile[] = [];
      const latest = new Map<string, { version: string; descriptor?: Descriptor }>();
      let [page] = await Promise.all([api<GalleryMember[]>(`${root}/member-face-gallery`), loadFaceEngine()]);
      for (;;) {
        signal.throwIfAborted();
        for (const member of page) {
          signal.throwIfAborted();
          const cached = known.current.get(member.id);
          const descriptor = cached?.version === member.photoVersion ? cached.descriptor : await loadTemplate(root, member, signal).catch(error => {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
            return undefined;
          });
          const entry = { version: member.photoVersion, descriptor };
          known.current.set(member.id, entry);
          latest.set(member.id, entry);
          if (descriptor) profiles.push({ ...member, descriptor });
        }
        if (page.length < 50) break;
        page = await api<GalleryMember[]>(`${root}/member-face-gallery?after=${page[page.length - 1].id}`);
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
  const gallery = useFaceGallery(!paused);
  const [recognized, setRecognized] = useState<Recognition>();
  const [hint, setHint] = useState<ScanHint>('waiting');
  const [scanError, setScanError] = useState(false);
  const saving = useRef(false);
  const recent = useRef(new Map<string, number>());
  const current = useRef({ profiles: gallery.data, record, clearFeedback: action.clearFeedback });
  current.current = { profiles: gallery.data, record, clearFeedback: action.clearFeedback };
  const ready = !paused && status === 'ready' && !gallery.error && !!gallery.data?.length;

  async function record(profile: FaceProfile) {
    if (saving.current || !ready) return;
    const now = Date.now();
    for (const [id, until] of recent.current) if (until <= now) recent.current.delete(id);
    if (recent.current.has(profile.id)) {
      setRecognized({ profile, status: 'recent' });
      return;
    }
    saving.current = true;
    setRecognized({ profile, status: 'saving' });
    try {
      const visit = await action.send<Visit>(`/members/${profile.id}/face-check-in`, { photoVersion: profile.photoVersion },
        { idempotent: true, message: 'Đã ghi nhận check-in.' });
      if (visit) {
        recent.current.set(profile.id, now + 60_000);
        onCheckedIn(visit);
      }
      setRecognized(value => value?.profile.id === profile.id ? { profile, status: visit ? 'saved' : 'retry' } : value);
    } finally { saving.current = false; }
  }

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
    let missed = 0;
    let seen = 0;
    let confident = 0;
    let stage: 'waiting' | 'review' | 'submitted' = 'waiting';
    async function scan() {
      try {
        const video = preview.current;
        const profiles = current.current.profiles;
        if (saving.current || !video?.srcObject || !profiles || document.visibilityState !== 'visible') return;
        const stream = video.srcObject;
        const frame = captureMemberFace(video);
        if (!frame) return;
        const match = await identifyMemberFace(frame, profiles);
        if (closed || video.srcObject !== stream || profiles !== current.current.profiles) return;
        setScanError(false);
        if (!('profile' in match)) {
          setHint(match.status);
          if (match.status === 'multiple-faces' || match.status === 'ambiguous' || ++missed >= 2) {
            candidate = '';
            seen = confident = 0;
            stage = 'waiting';
            setRecognized(undefined);
          }
          return;
        }
        missed = 0;
        setHint(match.status);
        if (candidate !== match.profile.id) {
          candidate = match.profile.id;
          seen = confident = 0;
          stage = 'waiting';
          setRecognized(undefined);
          current.current.clearFeedback();
        }
        seen++;
        if (match.status === 'match') confident++;
        else confident = 0;
        if (confident >= 2 && stage !== 'submitted') {
          stage = 'submitted';
          void current.current.record(match.profile);
        } else if (seen >= 2 && stage === 'waiting') {
          stage = 'review';
          setRecognized({ profile: match.profile, status: 'review' });
        }
      } catch {
        if (!closed) setScanError(true);
      } finally {
        if (!closed) timer = window.setTimeout(scan, candidate && stage !== 'submitted' ? 120 : 280);
      }
    }
    void scan();
    return () => { closed = true; window.clearTimeout(timer); setRecognized(undefined); setHint('waiting'); };
  }, [preview, ready]);

  return <div className="member-auto-check-in">
    <div className="member-face-image member-photo-camera-preview">
      <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={paused}/>
      {(paused || status !== 'ready') && <Camera size={32} aria-hidden="true"/>}
      {ready && recognized && <strong className="member-auto-camera-name" role="status">
        {recognized.status === 'review' ? t('Có thể khớp · {0}', recognized.profile.name) : recognized.profile.name}
      </strong>}
    </div>
    {paused ? <p className="muted">{t('Camera tự check-in đang tạm dừng.')}</p> : <>
      {status === 'opening' && <p className="muted" role="status">{t('Đang mở camera…')}</p>}
      {status === 'ready' && gallery.isLoading && <p className="muted" role="status">{t('Đang chuẩn bị ảnh hồ sơ để nhận diện…')}</p>}
      {ready && !recognized && <p className="muted" role="status">{t(scanHints[hint] ?? 'Mời từng hội viên nhìn thẳng vào camera để tự check-in.')}</p>}
      {ready && recognized?.status === 'review' && <div className="list-row service-list-row">
        <div className="member-identity"><MemberPhoto memberId={recognized.profile.id} version={recognized.profile.photoVersion} size="large"/>
          <div><strong>{recognized.profile.name}</strong><small>{t('Đối chiếu ảnh hồ sơ trước khi xác nhận.')}</small></div>
        </div>
        <button type="button" className="button" disabled={action.pending} onClick={() => void record(recognized.profile)}>{t('Xác nhận check-in')}</button>
      </div>}
      {recognized?.status === 'saving' && <p className="muted" role="status">{t('Đang ghi lượt vào…')}</p>}
      {recognized?.status === 'recent' && <p className="success" role="status">{t('Hội viên vừa được check-in.')}</p>}
      {recognized?.status === 'retry' && <button type="button" className="plain" onClick={() => void record(recognized.profile)}>{t('Thử lại')}</button>}
      {status === 'ready' && gallery.isSuccess && !gallery.data.length && <p className="notice">{t('Chưa có ảnh hội viên phù hợp để tự check-in.')}</p>}
      {(status === 'error' || status === 'idle') && <button type="button" className="plain" onClick={start}>{t('Mở camera')}</button>}
      {status === 'error' && <p className="error" role="alert">{t('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.')}</p>}
      {scanError && <p className="error" role="alert">{t('Chưa thể quét mặt. Hãy thử lại.')}</p>}
      <State query={{ isLoading: false, error: gallery.error }}/>
      {gallery.error && <button type="button" className="plain" disabled={gallery.isFetching}
        onClick={() => void gallery.refetch()}>{t('Tải lại ảnh hồ sơ')}</button>}
      {recognized && action.feedback}
    </>}
  </div>;
}
