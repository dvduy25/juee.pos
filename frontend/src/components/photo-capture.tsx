'use client';

import { useEffect, useState } from 'react';
import { Camera } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, faceFrameMessages, scanMemberFace } from '@/lib/member-face';

export type CaptureMode = 'photo' | 'face';

export function usePhotoUrl(image?: File) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!image) { setUrl(''); return; }
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return url;
}

export function PhotoCapture({ mode, title, photoLabel, filename, close, onChoose }: {
  mode: CaptureMode; title: string; photoLabel: string; filename: string; close: () => void; onChoose: (file: File) => void;
}) {
  const { t } = useLanguage();
  const { preview, status, start, stop } = useMemberCamera(true);
  const [draft, setDraft] = useState<File>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const url = usePhotoUrl(draft);
  const face = mode === 'face';
  const label = face ? 'Quét mặt' : 'Chụp ảnh';

  async function capture() {
    const video = preview.current;
    if (checking || status !== 'ready' || !video?.srcObject) return;
    const stream = video.srcObject;
    const current = () => video.srcObject === stream && video.closest('dialog')?.open;
    setError('');
    setChecking(true);
    try {
      const frame = captureMemberFace(video);
      if (!frame) throw new Error('Camera frame unavailable');
      if (face) {
        const result = await scanMemberFace(frame);
        if (!current()) return;
        if (result !== 'valid') { setError(faceFrameMessages[result]); return; }
      }
      const blob = await new Promise<Blob | null>(resolve => frame.toBlob(resolve, 'image/jpeg', 0.85));
      if (!current()) return;
      if (!blob?.size) throw new Error('Unable to encode photo');
      setDraft(new File([blob], filename, { type: 'image/jpeg' }));
      stop();
    } catch {
      if (current()) setError(face ? 'Chưa thể quét mặt. Hãy thử lại.' : 'Chưa thể chụp ảnh. Hãy thử lại.');
    } finally { setChecking(false); }
  }

  return <BusinessDialog title={t(title)} close={close}>
    <div className="member-face-image member-photo-camera-preview">
      <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={!!draft}/>
      {url ? <img src={url} alt={t(photoLabel)}/> : status !== 'ready' && <Camera size={32} aria-hidden="true"/>}
    </div>
    {checking && <p className="muted" role="status">{t(face ? 'Đang quét mặt…' : 'Đang chụp ảnh…')}</p>}
    {!checking && !draft && status === 'ready' && <p className="muted">{t('Nhìn thẳng vào camera để ảnh thấy rõ mặt.')}</p>}
    {!draft && status === 'opening' && <p className="muted" role="status">{t('Đang mở camera…')}</p>}
    {status === 'error' && <p className="error" role="alert">{t('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.')}</p>}
    {error && <p className="error" role="alert">{t(error)}</p>}
    <div className="actions member-face-actions">
      {draft ? <>
        <button type="button" className="plain" onClick={() => { setDraft(undefined); start(); }}>{t('Chụp lại')}</button>
        <button type="button" className="button" onClick={() => onChoose(draft)}>{t('Dùng ảnh này')}</button>
      </> : status === 'ready' ? <button type="button" className="button" onClick={() => void capture()} disabled={checking}>{t(label)}</button>
        : status !== 'opening' && <button type="button" className="button" onClick={start}>{t('Mở camera')}</button>}
    </div>
  </BusinessDialog>;
}
