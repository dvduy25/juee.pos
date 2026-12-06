'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useAction, useBusiness } from '@/hooks/use-business';
import { useFaceProfiles, useFaceScan, type FaceProfile } from '@/hooks/use-face-scan';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';
import { MemberPhoto } from './member-photo';
import type { Visit } from './members';

type GalleryMember = { id: string; name: string; photoVersion: string };
type Recognition = { profile: FaceProfile; status: 'review' | 'saving' | 'saved' | 'retry' | 'recent' };
type ScanHint = ReturnType<typeof useFaceScan>['hint'];
const scanHints: Partial<Record<ScanHint, string>> = {
  'no-face': 'Đưa mặt vào giữa khung và nhìn thẳng vào camera.',
  'multiple-faces': 'Mời từng hội viên đứng trước camera để check-in.',
  unmatched: 'Chưa khớp ảnh hồ sơ. Hãy nhìn thẳng vào camera ở nơi đủ sáng.',
  ambiguous: 'Có nhiều ảnh hồ sơ tương tự. Hãy chọn hội viên để xác nhận.',
};

function useFaceGallery(enabled: boolean) {
  const { root } = useBusiness();
  return useFaceProfiles(['member-face-gallery', root], enabled, async function* (signal) {
    let after = '';
    for (;;) {
      const page = await api<GalleryMember[]>(`${root}/member-face-gallery${after ? `?after=${after}` : ''}`);
      signal.throwIfAborted();
      for (const member of page) yield { ...member, photoPath: `${root}/members/${member.id}/photo` };
      if (page.length < 50) return;
      after = page[page.length - 1].id;
    }
  });
}

export function MemberAutoCheckIn({ paused, onCheckedIn }: { paused: boolean; onCheckedIn: (visit: Visit) => void }) {
  const { t } = useLanguage();
  const { preview, status, start, stop } = useMemberCamera();
  const action = useAction();
  const gallery = useFaceGallery(!paused);
  const [recognized, setRecognized] = useState<Recognition>();
  const saving = useRef(false);
  const recent = useRef(new Map<string, number>());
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
    if (paused) { stop(); setRecognized(undefined); }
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

  const { hint, failed: scanError } = useFaceScan({
    preview, ready, profiles: gallery.data, busy: () => saving.current,
    reset: changed => { setRecognized(undefined); if (changed) action.clearFeedback(); },
    review: profile => setRecognized({ profile, status: 'review' }),
    match: profile => void record(profile),
  });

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
