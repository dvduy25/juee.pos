'use client';

import { useLanguage } from '@/i18n/language';
import { useEffect, useRef, useState } from 'react';
import { circle, circleMarker, latLng, map, tileLayer, type LatLng, type Map as LeafletMap } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { BranchAddressSearch } from './branch-address-search';

type Pin = { latitude: number; longitude: number };
const streetZoom = 16;

export default function BranchPinMap({ pin, radius, onChoose }: { pin?: Pin; radius: number; onChoose: (pin: Pin) => void }) {
  const { t } = useLanguage();
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<LeafletMap>(null);
  const initialPin = useRef(pin);
  const [canChooseCenter, setCanChooseCenter] = useState(false);
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const latitude = pin?.latitude;
  const longitude = pin?.longitude;

  useEffect(() => {
    if (!container.current) return;
    const saved = initialPin.current;
    const start = saved ? latLng(saved.latitude, saved.longitude) : latLng(16.2, 107.5);
    const view = map(container.current, { scrollWheelZoom: false, doubleClickZoom: false, worldCopyJump: true })
      .setView(start, saved ? 17 : 5);
    instance.current = view;
    view.attributionControl.setPrefix(false);

    let hasTiles = false;
    const updateAvailability = () => setCanChooseCenter(hasTiles && view.getZoom() >= streetZoom);
    const tiles = tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
    tiles.on('loading', () => { hasTiles = false; updateAvailability(); });
    tiles.on('tileload', () => { hasTiles = true; setTilesUnavailable(false); updateAvailability(); });
    tiles.on('load', () => setTilesUnavailable(!hasTiles));
    tiles.addTo(view);
    view.on('zoomend', updateAvailability);
    view.on('click', ({ latlng }: { latlng: LatLng }) => {
      if (!hasTiles) return;
      const zoom = view.getZoom();
      if (zoom < streetZoom) view.setView(latlng, Math.min(zoom + 3, streetZoom));
      else {
        const point = latlng.wrap();
        onChoose({ latitude: point.lat, longitude: point.lng });
      }
    });

    return () => { instance.current = null; view.remove(); };
  }, [onChoose]);

  useEffect(() => {
    const view = instance.current;
    if (!view || latitude === undefined || longitude === undefined) return;
    const center = latLng(latitude, longitude);
    const range = circle(center, { radius, color: '#1158bb', weight: 2, fillOpacity: 0.15, interactive: false }).addTo(view);
    const marker = circleMarker(center, { radius: 7, color: '#fff', fillColor: '#1158bb', fillOpacity: 1, weight: 2, interactive: false }).addTo(view);
    return () => { range.remove(); marker.remove(); };
  }, [latitude, longitude, radius]);

  return <section className="branch-pin-map" aria-label={t('Bản đồ chọn vị trí chi nhánh')}>
    <BranchAddressSearch onSelect={point => {
      instance.current?.setView(latLng(point.latitude, point.longitude), 17);
      onChoose(point);
    }}/>
    <p className="muted">{t('Phóng to đến cửa hàng, rồi chạm đúng vị trí để đặt ghim.')}</p>
    <div className="branch-pin-map-frame">
      <div className="branch-location-map" ref={container}/>
      {canChooseCenter && <span className="branch-pin-crosshair" aria-hidden="true">+</span>}
    </div>
    {tilesUnavailable && <p className="error" role="status">{t('Chưa tải được bản đồ. Bạn vẫn có thể nhập hoặc dán tọa độ bên dưới.')}</p>}
    {canChooseCenter && <button type="button" className="plain" onClick={() => {
      const point = instance.current?.getCenter().wrap();
      if (point) onChoose({ latitude: point.lat, longitude: point.lng });
    }}>{t('Đặt ghim ở tâm bản đồ')}</button>}
  </section>;
}
