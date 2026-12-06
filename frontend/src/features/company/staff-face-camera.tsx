'use client';

import { useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useBusiness } from '@/hooks/use-business';
import { useFaceProfiles, useFaceScan, type FaceProfile, type FaceReference } from '@/hooks/use-face-scan';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { api } from '@/services/api-client';
import { StaffAvatar } from './staff-identity';

type GalleryPage = { profiles: Omit<FaceReference, 'photoPath'>[]; after?: string };
const scanHints = {
  'no-face': 'Đưa mặt vào giữa khung và nhìn thẳng vào camera.',
  'multiple-faces': 'Có nhiều khuôn mặt trong khung. Hãy để một người đứng trước camera.',
  unmatched: 'Chưa khớp ảnh hồ sơ. Hãy nhìn thẳng vào camera ở nơi đủ sáng.',
  ambiguous: 'Có nhiều ảnh nhân viên tương tự. Hãy chấm công trong mục Chấm công của tôi.',
};

export function StaffFaceCamera({ personal, checkout, record }: {
  personal?: FaceReference; checkout: boolean; record: (profile: FaceProfile) => Promise<boolean>;
}) {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const { preview, status, start, stop } = useMemberCamera(true);
  const gallery = useFaceProfiles(['staff-face-gallery', root, personal ? `own:${personal.photoVersion}` : 'branch'], true,
    async function* (signal) {
      if (personal) { yield { ...personal, photoPath: root + personal.photoPath }; return; }
      let after: string | undefined;
      do {
        const page = await api<GalleryPage>(`${root}/staff-clock/face-gallery${after ? `?after=${after}` : ''}`);
        signal.throwIfAborted();
        for (const profile of page.profiles) yield { ...profile, photoPath: `${root}/staff/${profile.id}/avatar` };
        after = page.after;
      } while (after);
    });
  const [candidate, setCandidate] = useState<FaceProfile>();
  const [scanStatus, setScanStatus] = useState<'review' | 'saving' | 'retry'>();
  const saving = useRef(false);
  const ready = status === 'ready' && !!gallery.data?.length && !gallery.error;
  const confirm = checkout ? 'Xác nhận check-out' : 'Xác nhận check-in';

  async function save(profile: FaceProfile) {
    if (saving.current) return;
    saving.current = true;
    setCandidate(profile);
    setScanStatus('saving');
    try {
      if (await record(profile)) stop();
      else setScanStatus('retry');
    } finally { saving.current = false; }
  }

  const { hint, failed } = useFaceScan({
    preview, ready, profiles: gallery.data, busy: () => saving.current || scanStatus === 'retry',
    reset: () => { setCandidate(undefined); setScanStatus(undefined); },
    review: profile => { setCandidate(profile); setScanStatus('review'); },
    match: profile => void save(profile),
  });

  return <div className="member-auto-check-in">
    <div className="member-face-image member-photo-camera-preview">
      <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={status !== 'ready'}/>
      {status !== 'ready' && <Camera size={32} aria-hidden="true"/>}
      {candidate && <strong className="member-auto-camera-name" role="status">
        {scanStatus === 'review' ? t('Có thể khớp · {0}', candidate.name) : candidate.name}
      </strong>}
    </div>
    {status === 'opening' && <p className="muted" role="status">{t('Đang mở camera…')}</p>}
    {status === 'ready' && gallery.isLoading && <p className="muted" role="status">{t('Đang chuẩn bị ảnh hồ sơ để nhận diện…')}</p>}
    {status === 'ready' && gallery.isSuccess && !gallery.data.length && <p className="notice">{t('Chưa có ảnh nhân viên phù hợp để nhận diện.')}</p>}
    {ready && !candidate && <p className="muted" role="status">{t(hint in scanHints ? scanHints[hint as keyof typeof scanHints] :
      'Mời từng nhân viên nhìn thẳng vào camera để chấm công.')}</p>}
    {scanStatus === 'saving' && <p className="muted" role="status">{t('Đang ghi lượt chấm công…')}</p>}
    {candidate && scanStatus === 'review' && <div className="list-row service-list-row">
      <div className="member-identity">
        {!personal && <StaffAvatar id={candidate.id} version={candidate.photoVersion}/>}
        <div><strong>{candidate.name}</strong><small>{t('Đối chiếu ảnh hồ sơ trước khi xác nhận.')}</small></div>
      </div>
      <button className="button" type="button" onClick={() => void save(candidate)}>{t(confirm)}</button>
    </div>}
    {candidate && scanStatus === 'retry' && <div className="actions">
      <button className="button" type="button" onClick={() => void save(candidate)}>{t('Thử lại')}</button>
      <button className="plain" type="button" onClick={() => { setCandidate(undefined); setScanStatus(undefined); }}>{t('Quét người khác')}</button>
    </div>}
    {(status === 'idle' || status === 'error') && <button className="plain" type="button" onClick={start}>{t('Mở camera')}</button>}
    {status === 'error' && <p className="error" role="alert">{t('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.')}</p>}
    {failed && <p className="error" role="alert">{t('Chưa thể quét mặt. Hãy thử lại.')}</p>}
    <State query={{ isLoading: false, error: gallery.error }}/>
    {gallery.error && <button className="plain" type="button" disabled={gallery.isFetching} onClick={() => void gallery.refetch()}>{t('Tải lại ảnh hồ sơ')}</button>}
  </div>;
}
