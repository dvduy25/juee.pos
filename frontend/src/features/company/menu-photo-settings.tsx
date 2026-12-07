'use client';

import { useId, useState } from 'react';
import { ChevronDown, ImageIcon, Pencil, Plus, Trash2 } from 'lucide-react';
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
  const photoList = useId();
  const [showPhotos, setShowPhotos] = useState(false);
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
  const atLimit = pages.length >= 20;

  function edit(photo: MenuPhoto | 'new') {
    setSelectedImage(undefined);
    setError('');
    action.clearFeedback();
    setEditor(photo);
  }

  return <Panel title={t('Ảnh menu tại quầy')} className="menu-photo-settings" action={<div className="actions menu-photo-settings-actions">
    <button type="button" className="plain" aria-expanded={showPhotos} aria-controls={photoList} onClick={() => setShowPhotos(open => !open)}>
      {photos.isSuccess ? t('Ảnh ({0})', pages.length) : t('Xem ảnh')} <ChevronDown size={15} aria-hidden="true"/>
    </button>
    <button type="button" className="button" aria-haspopup="dialog" disabled={action.pending || atLimit}
      title={atLimit ? t('Mỗi chi nhánh lưu tối đa 20 ảnh menu.') : undefined} onClick={() => edit('new')}>
      <Plus size={16} aria-hidden="true"/> {t('Thêm ảnh')}
    </button>
  </div>}>
    {!editor && !removing && action.feedback}
    <div id={photoList} hidden={!showPhotos}>
      {showPhotos && <>
        <p className="muted">{t('Hiển thị ở quầy phục vụ của {0}.', branch.name)}</p>
        <State query={photos}/>
        {photos.isSuccess && !pages.length && <p className="muted">{t('Chi nhánh chưa có ảnh menu.')}</p>}
        {atLimit && <p className="muted">{t('Mỗi chi nhánh lưu tối đa 20 ảnh menu.')}</p>}
        {!!pages.length && <ul className="menu-photo-library">
          {pages.map((photo, index) => <li key={photo.id}>
            <button type="button" className="plain menu-photo-thumbnail" aria-haspopup="dialog"
              aria-label={t('Xem ảnh menu trang {0}', index + 1)} onClick={() => setViewing(photo.id)}>
              <MenuPhotoImage key={photo.version} photo={photo} alt="" thumbnail/>
              <strong>{t('Trang')} {index + 1}</strong>
            </button>
            <div className="actions">
              <button type="button" className="icon" aria-haspopup="dialog" aria-label={t('Thay ảnh')} title={t('Thay ảnh')} onClick={() => edit(photo)}>
                <Pencil size={16} aria-hidden="true"/>
              </button>
              <button type="button" className="icon" aria-haspopup="dialog" aria-label={t('Gỡ ảnh')} title={t('Gỡ ảnh')}
                onClick={() => { action.clearFeedback(); setRemoving(photo); }}>
                <Trash2 size={16} aria-hidden="true"/>
              </button>
            </div>
          </li>)}
        </ul>}
      </>}
    </div>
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
          { method: 'PATCH', message: 'Đã lưu ảnh menu.' }).then(result => {
          if (result) { setEditor(undefined); setShowPhotos(true); }
        });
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
