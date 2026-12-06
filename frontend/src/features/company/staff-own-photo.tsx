'use client';

import { Camera } from 'lucide-react';
import { useRef, useState } from 'react';
import { PhotoCapture, usePhotoUrl } from '@/components/photo-capture';
import { BusinessDialog } from '@/components/business-dialog';
import { useAction, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, faceFrameMessages, scanMemberFace } from '@/lib/member-face';

export function OwnStaffPortrait() {
  const { t } = useLanguage();
  const clock = useData<{ canSetPhoto?: boolean }>('/staff-clock');
  const action = useAction();
  const [open, setOpen] = useState(false);
  const title = t('Ảnh đại diện của tôi');
  return <>
    {clock.data?.canSetPhoto && <button className="plain" type="button" aria-haspopup="dialog" onClick={() => {
      action.clearFeedback(); setOpen(true);
    }}>{title}</button>}
    {open && <BusinessDialog title={title} close={() => setOpen(false)} pending={action.pending}>
      <StaffOwnPhoto pending={action.pending} save={async image => {
        const form = new FormData();
        form.set('image', image);
        if (await action.send('/staff-clock/photo', form, { message: 'Đã lưu ảnh đại diện.' })) setOpen(false);
      }}/>
      {action.feedback}
    </BusinessDialog>}
    {!open && action.feedback}
  </>;
}

function StaffOwnPhoto({ pending, save }: {
  pending: boolean; save: (image: File) => Promise<void>;
}) {
  const { t } = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [capturing, setCapturing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const url = usePhotoUrl(file);

  function choose(image: File) {
    const issue = image.size > 4 * 1024 * 1024 ? 'Tệp ảnh vượt quá 4 MB.' : !image.size ? 'Tệp ảnh trống.' : '';
    setError(issue);
    setFile(issue ? undefined : image);
  }

  async function submitPhoto(form: HTMLFormElement) {
    if (!file || !url || checking || pending) return;
    setChecking(true);
    setError('');
    try {
      const picture = new Image();
      picture.src = url;
      await picture.decode();
      const frame = captureMemberFace(picture);
      if (!frame) throw new Error('Photo unavailable');
      const result = await scanMemberFace(frame);
      if (!form.isConnected || !form.closest('dialog')?.open) return;
      if (result !== 'valid') { setError(faceFrameMessages[result]); return; }
      await save(file);
    } catch { setError('Chưa thể kiểm tra ảnh đại diện. Hãy chọn ảnh rõ mặt rồi thử lại.'); }
    finally { setChecking(false); }
  }

  return <>
    <p className="muted">{t('Chọn hoặc chụp ảnh thấy rõ mặt của bạn để chấm công.')}</p>
    <form onSubmit={event => { event.preventDefault(); void submitPhoto(event.currentTarget); }}>
      {url && <img className="member-photo" src={url} alt={t('Ảnh đại diện đã chọn')}/>}
      <label>{t('Ảnh đại diện')}<input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={checking || pending}
        onChange={event => { const image = event.currentTarget.files?.[0]; if (image) choose(image); }}/>
        <small>{t('JPG, PNG hoặc WebP, tối đa 4 MB.')}</small>
      </label>
      {error && <p className="error" role="alert">{t(error)}</p>}
      {checking && !pending && <p className="muted" role="status">{t('Đang kiểm tra ảnh đại diện…')}</p>}
      <div className="actions member-face-actions">
        <button type="button" className="plain" aria-haspopup="dialog" disabled={checking || pending} onClick={() => setCapturing(true)}>
          <Camera size={17} aria-hidden="true"/> {t('Chụp ảnh bằng camera')}
        </button>
        <button type="submit" className="button" disabled={!file || checking || pending}>{t('Lưu ảnh đại diện')}</button>
      </div>
    </form>
    {capturing && <PhotoCapture mode="photo" title="Chụp ảnh đại diện" photoLabel="Ảnh đại diện" filename="anh-dai-dien.jpg"
      close={() => setCapturing(false)} onChoose={image => {
        if (input.current) input.current.value = '';
        choose(image);
        setCapturing(false);
      }}/>}
  </>;
}
