'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ImageIcon, ZoomIn, ZoomOut } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { State } from '@/components/business-ui';
import { useBusiness, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { apiBlob } from '@/services/api-client';

export type MenuPhoto = { id: string; version: string };
export const menuPhotosPath = '/menu-photos';
export const menuPhotoPath = (photo: MenuPhoto) => `${menuPhotosPath}/${photo.id}/${photo.version}`;

export function MenuPhotoImage({ photo, alt, thumbnail = false }: { photo: MenuPhoto; alt: string; thumbnail?: boolean }) {
  const { root } = useBusiness();
  const target = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!thumbnail);
  const [url, setUrl] = useState('');
  const photoBlob = useQuery({ queryKey: ['menu-photo', root, photo.id, photo.version],
    queryFn: () => apiBlob(root + menuPhotoPath(photo)), enabled: visible, staleTime: 120_000, gcTime: 120_000 });

  useEffect(() => {
    const element = target.current;
    if (visible || !element) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '120px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!photoBlob.data) return;
    const next = URL.createObjectURL(photoBlob.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photoBlob.data]);

  return <div ref={target} className="menu-photo-picture">
    {url ? <img src={url} alt={alt}/> : <State query={photoBlob}/>}
  </div>;
}

function MenuPhotoViewer() {
  const { t } = useLanguage();
  const photos = useData<MenuPhoto[]>(menuPhotosPath, 12000);
  const [selected, setSelected] = useState('');
  const [zoom, setZoom] = useState(false);
  const pages = photos.data ?? [];
  const current = Math.max(0, pages.findIndex(photo => photo.id === selected));
  const photo = pages[current];

  function select(index: number) {
    setSelected(pages[index].id);
    setZoom(false);
  }

  return <div className="menu-photo-viewer">
    <State query={photos}/>
    {photos.isSuccess && !photo && <p className="muted">{t('Chi nhánh chưa có ảnh menu.')}</p>}
    {photo && <>
      <div className="menu-photo-controls">
        {pages.length > 1 && <div className="actions">
          <button type="button" className="plain" disabled={current === 0} onClick={() => select(current - 1)}>
            <ChevronLeft size={18} aria-hidden="true"/> {t('Trang trước')}
          </button>
          <span aria-live="polite">{t('Trang {0}/{1}', current + 1, pages.length)}</span>
          <button type="button" className="plain" disabled={current >= pages.length - 1} onClick={() => select(current + 1)}>
            {t('Trang sau')} <ChevronRight size={18} aria-hidden="true"/>
          </button>
        </div>}
        <button type="button" className="plain" aria-pressed={zoom} onClick={() => setZoom(value => !value)}>
          {zoom ? <ZoomOut size={17} aria-hidden="true"/> : <ZoomIn size={17} aria-hidden="true"/>}
          {t(zoom ? 'Thu nhỏ ảnh menu' : 'Phóng to ảnh menu')}
        </button>
      </div>
      <div className={`menu-photo-frame${zoom ? ' menu-photo-zoom' : ''}`} role={zoom ? 'region' : undefined}
        aria-label={zoom ? t('Ảnh menu phóng to') : undefined} tabIndex={zoom ? 0 : undefined}>
        <MenuPhotoImage key={photo.version} photo={photo} alt={t('Ảnh menu trang {0}', current + 1)}/>
      </div>
    </>}
  </div>;
}

export function MenuPhotosDesk() {
  return <section className="card"><MenuPhotoViewer/></section>;
}

export function MenuPhotosButton() {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="plain" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ImageIcon size={17} aria-hidden="true"/> {t('Xem menu')}
    </button>
    {open && <BusinessDialog title={t('Xem menu')} className="menu-photo-dialog" close={() => setOpen(false)}><MenuPhotoViewer/></BusinessDialog>}
  </>;
}
