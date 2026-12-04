'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, ScanFace } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, faceFrameMessages, scanMemberFace } from '@/lib/member-face';
import { MemberPhoto } from './member-photo';

type CaptureMode = 'photo' | 'face';

function usePhotoUrl(image?: File) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!image) { setUrl(''); return; }
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return url;
}

export function MemberPhotoField({ member, image, onChange, pending }: {
  member?: { id: string; photo?: { version: string } }; image?: File; onChange: (file?: File) => void; pending: boolean;
}) {
  const { t } = useLanguage();
  const url = usePhotoUrl(image);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<CaptureMode>();
  const version = member?.photo?.version;

  return <>
    {url && <img className="member-photo" src={url} alt={t('Ảnh hội viên')}/>}
    {!url && member && version && <MemberPhoto memberId={member.id} version={version} size="large"/>}
    <label>{version ? t('Đổi ảnh hội viên') : t('Ảnh hội viên')}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={pending} onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;
        const issue = file.size > 4 * 1024 * 1024 ? 'Tệp ảnh vượt quá 4 MB.' : !file.size ? 'Tệp ảnh trống.' : '';
        event.currentTarget.setCustomValidity(issue && t(issue));
        setError(issue);
        onChange(issue ? undefined : file);
      }}/>
      <small>{t('JPG, PNG hoặc WebP, tối đa 4 MB.')}</small>
    </label>
    <div className="actions member-face-actions">
      <button type="button" className="plain" aria-haspopup="dialog" disabled={pending} onClick={() => setMode('photo')}>
        <Camera size={17} aria-hidden="true"/> {t('Chụp ảnh bằng camera')}
      </button>
      <button type="button" className="plain" aria-haspopup="dialog" disabled={pending} onClick={() => setMode('face')}>
        <ScanFace size={17} aria-hidden="true"/> {t('Quét mặt')}
      </button>
    </div>
    {error && <p className="error" role="alert">{t(error)}</p>}
    {mode && <MemberPhotoCapture mode={mode} close={() => setMode(undefined)} onChoose={file => {
      if (input.current) { input.current.value = ''; input.current.setCustomValidity(''); }
      setError('');
      onChange(file);
      setMode(undefined);
    }}/>}
  </>;
}

function MemberPhotoCapture({ mode, close, onChoose }: { mode: CaptureMode; close: () => void; onChoose: (file: File) => void }) {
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
      setDraft(new File([blob], 'anh-hoi-vien.jpg', { type: 'image/jpeg' }));
      stop();
    } catch {
      if (current()) setError(face ? 'Chưa thể quét mặt. Hãy thử lại.' : 'Chưa thể chụp ảnh. Hãy thử lại.');
    } finally { setChecking(false); }
  }

  return <BusinessDialog title={t(face ? 'Quét mặt để tạo ảnh hội viên' : 'Chụp ảnh hội viên')} close={close}>
    <div className="member-face-image member-photo-camera-preview">
      <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={!!draft}/>
      {url ? <img src={url} alt={t('Ảnh hội viên')}/> : status !== 'ready' && <Camera size={32} aria-hidden="true"/>}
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
