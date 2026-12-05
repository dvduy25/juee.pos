'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, ScanFace, UserRound } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useBusiness } from '@/hooks/use-business';
import { useMemberCamera } from '@/hooks/use-member-camera';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, compareMemberFace, faceFrameMessages } from '@/lib/member-face';
import { apiBlob } from '@/services/api-client';

const scanErrors = {
  mismatch: 'Khuôn mặt chưa khớp với ảnh hồ sơ. Hãy kiểm tra rồi quét lại.',
  'invalid-reference': 'Ảnh hồ sơ cần có một khuôn mặt rõ. Hãy cập nhật ảnh rồi thử lại.',
  ...faceFrameMessages,
} as const;

export function FaceCheckPanel({ photoPath, photoVersion, photoLabel, confirmLabel, pending, confirm, stopOnMatch = false }: {
  photoPath: string; photoVersion: string; photoLabel: string; confirmLabel: string; pending: boolean; confirm: () => Promise<void>;
  stopOnMatch?: boolean;
}) {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const reference = useRef<HTMLImageElement>(null);
  const { preview, active, status, start, stop } = useMemberCamera();
  const photo = useQuery({ queryKey: ['face-photo', root, photoPath, photoVersion],
    queryFn: () => apiBlob(`${root}${photoPath}`), gcTime: 0 });
  const [photoUrl, setPhotoUrl] = useState('');
  const [photoReady, setPhotoReady] = useState(false);
  const [photoError, setPhotoError] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [matched, setMatched] = useState(false);
  const ready = status === 'ready';
  const cameraStopped = stopOnMatch && matched && !active;
  const canConfirm = matched && (ready || cameraStopped);

  useEffect(() => {
    if (!photo.data) return;
    const url = URL.createObjectURL(photo.data);
    setPhotoReady(false);
    setPhotoError(false);
    setMatched(false);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.data]);

  async function scan() {
    if (scanning || pending || !ready || !photoReady || !reference.current || !preview.current) return;
    setScanError('');
    setMatched(false);
    setScanning(true);
    try {
      const stream = preview.current.srcObject;
      const photoSource = reference.current.src;
      const enrolled = captureMemberFace(reference.current);
      const frame = captureMemberFace(preview.current);
      if (!enrolled || !frame) throw new Error('Face images unavailable');
      const result = await compareMemberFace(enrolled, frame);
      if (preview.current?.srcObject !== stream || reference.current?.src !== photoSource) return;
      if (result === 'match') {
        setMatched(true);
        if (stopOnMatch) stop();
      }
      else setScanError(scanErrors[result]);
    } catch {
      setScanError('Chưa thể đối chiếu khuôn mặt. Hãy thử quét lại.');
    } finally { setScanning(false); }
  }

  return <>
    <div className="member-face-previews">
      <figure><div className="member-face-image">
        {photoUrl && !photoError ? <img ref={reference} src={photoUrl} alt={t(photoLabel)} onLoad={() => setPhotoReady(true)}
          onError={() => { setPhotoReady(false); setPhotoError(true); }}/>
          : <UserRound size={32} aria-hidden="true"/>}
      </div><figcaption>{t(photoLabel)}</figcaption></figure>
      <figure><div className="member-face-image">
        <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={!active}/>
        {!ready && <Camera size={32} aria-hidden="true"/>}
      </div><figcaption>{t(cameraStopped ? 'Camera đã tắt' : 'Camera trực tiếp')}</figcaption></figure>
    </div>
    <State query={photo}/>
    {photoError && <p className="error" role="alert">{t('Không đọc được ảnh hồ sơ.')}</p>}
    {status === 'error' && <p className="error" role="alert">{t('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.')}</p>}
    {scanError && <p className="error" role="alert">{t(scanError)}</p>}
    {scanning && <p className="muted" role="status">{t('Đang đối chiếu khuôn mặt…')}</p>}
    {canConfirm && <p className="success" role="status">{t('Khuôn mặt khớp với ảnh hồ sơ.')}</p>}
    <div className="actions member-face-actions">
      {!ready ? <button type="button" className={cameraStopped ? 'plain' : 'button'} disabled={active || !photoReady || pending} onClick={() => {
        setScanError(''); setMatched(false); start();
      }}><Camera size={17} aria-hidden="true"/> {t(cameraStopped ? 'Quét lại' : active ? 'Đang mở camera…' : 'Mở camera')}</button>
      : <button type="button" className={matched ? 'plain' : 'button'} disabled={scanning || !photoReady || pending} onClick={() => void scan()}>
        <ScanFace size={17} aria-hidden="true"/> {t(matched || scanError ? 'Quét lại' : 'Quét mặt')}</button>}
      {canConfirm && <button type="button" className="button" disabled={pending || scanning || !photoReady}
        onClick={() => void confirm()}>{t(confirmLabel)}</button>}
    </div>
  </>;
}
