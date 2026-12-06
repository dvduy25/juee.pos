'use client';

import { useState } from 'react';
import { ImageIcon, Plus } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Panel, State } from '@/components/business-ui';
import { MenuPhotoImage, menuPhotoPath, menuPhotosPath, type MenuPhoto } from '@/features/dashboard/menu-photos';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { submit } from '@/lib/format';

export function MenuPhotoSettings() {
  const { t } = useLanguage();
  const { branch } = useBusiness();
  const photos = useData<MenuPhoto[]>(menuPhotosPath, 12000);
  const action = useAction();
  const [editor, setEditor] = useState<MenuPhoto | 'new'>();
  const [removing, setRemoving] = useState<MenuPhoto>();
  const [viewing, setViewing] = useState<string>();
  const [selectedImage, setSelectedImage] = useState<File>();
  const [error, setError] = useState('');
  const pages = photos.data ?? [];
  const previewIndex = pages.findIndex(photo => photo.id === viewing);
  const preview = pages[previewIndex];
  const editorTitle = editor === 'new' ? 'Thêm ảnh menu' : 'Thay ảnh menu';
  const removingIndex = pages.findIndex(photo => photo.id === removing?.id);

  function edit(photo: MenuPhoto | 'new') {
    setSelectedImage(undefined);
    setError('');
    action.clearFeedback();
    setEditor(photo);
  }

  return <Panel title={t('Ảnh menu tại quầy')} action={<button type="button" className="button" aria-haspopup="dialog"
    disabled={action.pending || pages.length >= 20} onClick={() => edit('new')}>
    <Plus size={17} aria-hidden="true"/> {t('Thêm ảnh menu')}
  </button>}>
    <p className="muted">{t('Hiển thị ở quầy phục vụ của {0}.', branch.name)}</p>
    <State query={photos}/>
    {photos.isSuccess && !pages.length && <p className="muted">{t('Chi nhánh chưa có ảnh menu.')}</p>}
    {pages.length >= 20 && <p className="muted">{t('Mỗi chi nhánh lưu tối đa 20 ảnh menu.')}</p>}
    {!editor && !removing && action.feedback}
    {!!pages.length && <ul className="menu-photo-library">
      {pages.map((photo, index) => <li key={photo.id}>
        <button type="button" className="plain menu-photo-thumbnail" aria-haspopup="dialog"
          aria-label={t('Xem ảnh menu trang {0}', index + 1)} onClick={() => setViewing(photo.id)}>
          <MenuPhotoImage key={photo.version} photo={photo} alt="" thumbnail/>
        </button>
        <strong>{t('Ảnh menu trang {0}', index + 1)}</strong>
        <div className="actions">
          <button type="button" className="plain" aria-haspopup="dialog" onClick={() => edit(photo)}>{t('Thay ảnh')}</button>
          <button type="button" className="plain" aria-haspopup="dialog" onClick={() => { action.clearFeedback(); setRemoving(photo); }}>{t('Gỡ ảnh')}</button>
        </div>
      </li>)}
    </ul>}
    {preview && <BusinessDialog title={t('Ảnh menu trang {0}', previewIndex + 1)} close={() => setViewing(undefined)} className="menu-photo-dialog">
      <div className="menu-photo-frame"><MenuPhotoImage key={preview.version} photo={preview} alt={t('Ảnh menu trang {0}', previewIndex + 1)}/></div>
    </BusinessDialog>}
    {editor && <BusinessDialog title={t(editorTitle)} close={() => setEditor(undefined)} pending={action.pending} closeLabel="Hủy">
      <form onSubmit={event => submit(event, form => {
        if (!selectedImage?.size) { setError('Hãy chọn ảnh menu.'); return; }
        if (selectedImage.size > 4 * 1024 * 1024) { setError('Tệp ảnh vượt quá 4 MB.'); return; }
        form.set('image', selectedImage);
        const target = editor === 'new' ? menuPhotosPath : menuPhotoPath(editor);
        void action.send(target, form, editor === 'new' ? { idempotent: true, message: 'Đã lưu ảnh menu.' } :
          { method: 'PATCH', message: 'Đã lưu ảnh menu.' }).then(result => { if (result) setEditor(undefined); });
      })}>
        <label>{t('Chọn ảnh menu')}
          <input name="image" type="file" accept="image/jpeg,image/png,image/webp" required disabled={action.pending}
            onChange={event => { setSelectedImage(event.target.files?.[0]); setError(''); action.clearFeedback(); }}/>
          <small>{t('JPG, PNG hoặc WebP, tối đa 4 MB.')}</small>
        </label>
        {error && <p className="error" role="alert">{t(error)}</p>}
        {action.feedback}
        <button type="submit" className="button" disabled={action.pending}>
          <ImageIcon size={17} aria-hidden="true"/> {t(action.pending ? 'Đang lưu…' : 'Lưu ảnh menu')}
        </button>
      </form>
    </BusinessDialog>}
    {removing && <BusinessDialog title={t('Gỡ ảnh menu')} close={() => setRemoving(undefined)} pending={action.pending} closeLabel="Hủy">
      <p>{t('Gỡ ảnh này khỏi menu tại quầy?')}</p>
      {removingIndex >= 0 && <div className="menu-photo-frame"><MenuPhotoImage photo={removing} alt={t('Ảnh menu trang {0}', removingIndex + 1)}/></div>}
      {action.feedback}
      <button type="button" className="button" disabled={action.pending} onClick={() => {
        void action.send(menuPhotoPath(removing), undefined, { method: 'DELETE', message: 'Đã gỡ ảnh menu.' })
          .then(result => { if (result) setRemoving(undefined); });
      }}>{t('Gỡ ảnh menu')}</button>
    </BusinessDialog>}
  </Panel>;
}
