'use client';

import { useLanguage } from '@/i18n/language';
import { useState, type ClipboardEvent } from 'react';
import { LocateFixed, MapPin } from 'lucide-react';
import { currentPosition } from '@/lib/location';
import type { BranchLocation } from '@/types/business';

export function readBranchLocation(form: FormData): BranchLocation {
  const latitude = form.get('latitude');
  const longitude = form.get('longitude');
  if (!latitude || !longitude) throw new Error('Hãy nhập cả vĩ độ và kinh độ của chi nhánh.');
  return { latitude: Number(latitude), longitude: Number(longitude), radiusMeters: Number(form.get('radiusMeters')) };
}

export function BranchLocationFields({ location, onLocating }: { location?: BranchLocation; onLocating: (pending: boolean) => void }) {
  const { t } = useLanguage();
  const [latitude, setLatitude] = useState(location?.latitude.toString() ?? '');
  const [longitude, setLongitude] = useState(location?.longitude.toString() ?? '');
  const [radius, setRadius] = useState(location?.radiusMeters.toString() ?? '100');
  const [map, setMap] = useState('');
  const [pending, setPending] = useState(false);
  const [accuracy, setAccuracy] = useState<number>();
  const [error, setError] = useState('');

  async function locate() {
    setPending(true); onLocating(true); setError(''); setMap(''); setAccuracy(undefined);
    try {
      const position = await currentPosition();
      setLatitude(position.latitude.toFixed(6));
      setLongitude(position.longitude.toFixed(6));
      setAccuracy(Math.ceil(position.accuracy));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa lấy được vị trí hiện tại.');
    } finally { setPending(false); onLocating(false); }
  }

  const lat = Number(latitude), lng = Number(longitude), meters = Number(radius);
  const validPin = !!latitude && !!longitude && Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180;
  const previewAvailable = validPin && Math.abs(lat) < 85 && Number.isInteger(meters) && meters >= 20 && meters <= 2000;

  function pasteCoordinates(event: ClipboardEvent<HTMLInputElement>) {
    const pair = event.clipboardData.getData('text').trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
    if (!pair) return;
    event.preventDefault();
    const [, pastedLatitude, pastedLongitude] = pair;
    if (Math.abs(Number(pastedLatitude)) > 90 || Math.abs(Number(pastedLongitude)) > 180) {
      setError('Tọa độ nằm ngoài phạm vi hợp lệ. Kiểm tra lại vĩ độ và kinh độ.');
      return;
    }
    setLatitude(pastedLatitude); setLongitude(pastedLongitude); setAccuracy(undefined); setMap(''); setError('');
  }
  function preview() {
    const latSpan = Math.max(0.001, meters / 111000) * 1.5;
    const lonSpan = latSpan / Math.max(0.2, Math.cos(lat * Math.PI / 180));
    const bbox = [Math.max(-180, lng - lonSpan), Math.max(-85.05, lat - latSpan),
      Math.min(180, lng + lonSpan), Math.min(85.05, lat + latSpan)];
    const params = new URLSearchParams({ bbox: bbox.join(','), layer: 'mapnik', marker: `${lat},${lng}` });
    setMap(`https://www.openstreetmap.org/export/embed.html?${params}`);
  }

  return <fieldset className="branch-location">
    <legend><MapPin size={16} aria-hidden="true"/> {t("Vị trí chi nhánh")}</legend>
    <p className="muted">{t("Ghim tại cửa hàng bằng vị trí hiện tại hoặc nhập tọa độ. Bán kính tính từ ghim dùng để kiểm tra khách gọi món QR.")}</p>
    <div className="actions business-filters">
      <button className="plain" type="button" onClick={() => void locate()} disabled={pending}><LocateFixed size={17} aria-hidden="true"/>
        {pending ? t("Đang lấy vị trí…") : t("Ghim vị trí hiện tại")}</button>
      <button className="plain" type="button" onClick={preview} disabled={!previewAvailable || pending}>
        {t("Xem ghim trên bản đồ")}</button>
    </div>
    <div className="form-grid form-grid-business">
      <label>{t("Vĩ độ")}<input name="latitude" type="number" step="any" min={-90} max={90} required readOnly={pending}
        value={latitude} onPaste={pasteCoordinates} onChange={event => { setLatitude(event.target.value); setMap(''); setAccuracy(undefined); setError(''); }}/></label>
      <label>{t("Kinh độ")}<input name="longitude" type="number" step="any" min={-180} max={180} required readOnly={pending}
        value={longitude} onPaste={pasteCoordinates} onChange={event => { setLongitude(event.target.value); setMap(''); setAccuracy(undefined); setError(''); }}/></label>
      <label>{t("Bán kính (m)")}<input name="radiusMeters" type="number" min={20} max={2000} step={1} required
        value={radius} onChange={event => { setRadius(event.target.value); setMap(''); }}/></label>
    </div>
    <small className="muted">{t('Bạn có thể dán cả cặp tọa độ từ bản đồ vào ô Vĩ độ hoặc Kinh độ.')}</small>
    {accuracy !== undefined && <p className={accuracy >= meters ? 'notice' : 'muted'} role="status">
      {t('Sai số vị trí hiện tại khoảng {0} m.', accuracy)}{' '}
      {accuracy >= meters && t('Sai số bằng hoặc lớn hơn bán kính. Hãy thử lại ở nơi thoáng hoặc nhập tọa độ từ bản đồ.')}
    </p>}
    {map && <iframe className="branch-location-map" title={t("Ghim vị trí chi nhánh trên OpenStreetMap")} src={map} loading="lazy"/>}
    {error && <p className="error" role="alert">{t(error)}</p>}
  </fieldset>;
}
