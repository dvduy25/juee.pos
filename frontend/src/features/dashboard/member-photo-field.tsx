'use client';

import { useRef, useState } from 'react';
import { Camera, ScanFace } from 'lucide-react';
import { PhotoCapture, usePhotoUrl, type CaptureMode } from '@/components/photo-capture';
import { useLanguage } from '@/i18n/language';
import { MemberPhoto } from './member-photo';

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
    {mode && <PhotoCapture mode={mode} title={mode === 'face' ? 'Quét mặt để tạo ảnh hội viên' : 'Chụp ảnh hội viên'}
      photoLabel="Ảnh hội viên" filename="anh-hoi-vien.jpg" close={() => setMode(undefined)} onChoose={file => {
      if (input.current) { input.current.value = ''; input.current.setCustomValidity(''); }
      setError('');
      onChange(file);
      setMode(undefined);
    }}/>}
  </>;
}
