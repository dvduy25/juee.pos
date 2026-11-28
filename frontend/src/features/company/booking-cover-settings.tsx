'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ImageIcon } from 'lucide-react';
import { State } from '@/components/business-ui';
import { useLanguage } from '@/i18n/language';
import { api, apiBlob } from '@/services/api-client';

export function BookingCoverSettings({ path, version, onChange }: {
  path: string;
  version?: string;
  onChange: () => Promise<void>;
}) {
  const { t } = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [error, setError] = useState('');
  const preview = useQuery({ queryKey: ['booking-cover', path, version], enabled: !!version,
    queryFn: () => apiBlob(`${path}/cover/${version}`) });
  useEffect(() => {
    const url = preview.data ? URL.createObjectURL(preview.data) : '';
    setPreviewUrl(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [preview.data]);

  const save = useMutation({
    mutationFn: (data: FormData | null) => data ? api(path + '/cover', 'PATCH', data) : api(path + '/cover', 'DELETE'),
    onSuccess: async () => {
      if (input.current) input.current.value = '';
      await onChange();
    },
  });
  const message = error || save.error?.message || '';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    const file = form.get('image');
    if (!(file instanceof File) || !file.size) {
      setError('Chọn ảnh bìa đặt trước.');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setError('Tệp ảnh vượt quá 4 MB.');
      return;
    }
    setError('');
    save.mutate(form);
  }

  return <section className="card booking-cover-settings">
    <h2><ImageIcon size={19} aria-hidden="true"/>{t("Ảnh bìa trang Đặt trước")}</h2>
    {version ? <>
      <State query={preview}/>
      {previewUrl && <img className="booking-cover-preview" src={previewUrl} alt={t("Ảnh bìa đang dùng")}/>}
    </> : <p className="muted">{t("Chưa có ảnh bìa.")}</p>}
    <form onSubmit={submit}>
      <label>{t(version ? "Chọn ảnh thay thế" : "Chọn ảnh bìa")}
        <input ref={input} type="file" name="image" accept="image/jpeg,image/png,image/webp" required disabled={save.isPending}
          onChange={() => { setError(''); save.reset(); }}/>
        <small>{t("JPG, PNG hoặc WebP, tối đa 4 MB.")}</small>
      </label>
      {message && <p role="alert" className="error">{t(message)}</p>}
      <div className="actions">
        <button type="submit" className="button" disabled={save.isPending}>{t(save.isPending ? "Đang lưu…" : "Lưu ảnh bìa")}</button>
        {version && <button type="button" className="plain" disabled={save.isPending}
          onClick={() => { setError(''); save.mutate(null); }}>{t("Gỡ ảnh bìa")}</button>}
      </div>
    </form>
  </section>;
}
