'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/i18n/language';

const maxImageSize = 4 * 1024 * 1024;

export function ProductImageField({ current, name = 'image', label = 'Ảnh sản phẩm', clearable = false }: {
  current?: string; name?: string; label?: string; clearable?: boolean;
}) {
  const { t } = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState('');
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => { input.current?.setCustomValidity(''); setPreview(''); setRemove(false); setError(''); };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const src = preview || (remove ? '' : current);
  return <>
    <label>{t(label)}<input ref={input} name={name} type="file" accept="image/jpeg,image/png,image/webp" className="product-image-input"
      onChange={event => {
        const field = event.currentTarget;
        const file = field.files?.[0];
        const message = file && file.size > maxImageSize ? t("Tệp ảnh vượt quá 4 MB.") : '';
        field.setCustomValidity(message);
        setError(message);
        setPreview(file && !message ? URL.createObjectURL(file) : '');
        if (file) setRemove(false);
      }}/><small>{t("JPG, PNG hoặc WebP, tối đa 4 MB.")}</small></label>
    {error && <p className="error" role="alert">{error}</p>}
    {src && <img className="product-image-preview" src={src} alt={t("Xem trước ảnh sản phẩm")}/>}
    {clearable && preview && <button type="button" className="plain" onClick={() => {
      if (input.current) input.current.value = '';
      setPreview('');
    }}>{t("Bỏ ảnh đã chọn")}</button>}
    {current && !preview && <label className="check"><input name="removeImage" type="checkbox" checked={remove}
      onChange={event => setRemove(event.target.checked)}/> {t("Xóa ảnh hiện tại")}</label>}
  </>;
}
