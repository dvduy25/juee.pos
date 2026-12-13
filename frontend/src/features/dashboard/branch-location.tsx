'use client';

import { useLanguage } from '@/i18n/language';
import dynamic from 'next/dynamic';
import { useCallback, useState, type ClipboardEvent } from 'react';
import { LocateFixed, MapPin } from 'lucide-react';
import { currentPosition, LocationPermissionError } from '@/lib/location';
import type { BranchLocation } from '@/types/business';

const BranchPinMap = dynamic(() => import('./branch-pin-map'), { ssr: false });

export function readBranchLocation(form: FormData, optional = false): BranchLocation | undefined {
  const latitude = form.get('latitude');
  const longitude = form.get('longitude');
  if (optional && !latitude && !longitude) return undefined;
  if (!latitude || !longitude) throw new Error('Hãy nhập cả vĩ độ và kinh độ của chi nhánh.');
  return { latitude: Number(latitude), longitude: Number(longitude), radiusMeters: Number(form.get('radiusMeters')) };
}

export function BranchLocationFields({ location, onLocating, required = true }: {
  location?: BranchLocation; onLocating: (pending: boolean) => void; required?: boolean;
}) {
  const { t } = useLanguage();
  const [latitude, setLatitude] = useState(location?.latitude.toString() ?? '');
  const [longitude, setLongitude] = useState(location?.longitude.toString() ?? '');
  const [radius, setRadius] = useState(location?.radiusMeters.toString() ?? '100');
  const [mapOpen, setMapOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [accuracy, setAccuracy] = useState<number>();
  const [error, setError] = useState('');

  async function locate() {
    setPending(true); onLocating(true); setError(''); setMapOpen(false); setAccuracy(undefined);
    try {
      const position = await currentPosition();
      setLatitude(position.latitude.toFixed(6));
      setLongitude(position.longitude.toFixed(6));
      setAccuracy(Math.ceil(position.accuracy));
    } catch (cause) {
      setError(cause instanceof LocationPermissionError
        ? 'Quyền vị trí đang bị chặn. Bạn có thể bấm Chọn trên bản đồ để đặt ghim hoặc cấp quyền Vị trí trong trình duyệt rồi thử lại.'
        : cause instanceof Error ? cause.message : 'Chưa lấy được vị trí hiện tại.');
    } finally { setPending(false); onLocating(false); }
  }

  const lat = Number(latitude), lng = Number(longitude), meters = Number(radius);
  const mapPin = latitude && longitude && Math.abs(lat) < 85.05 && Math.abs(lng) <= 180 ? { latitude: lat, longitude: lng } : undefined;
  const choosePin = useCallback((point: Pick<BranchLocation, 'latitude' | 'longitude'>) => {
    setLatitude(point.latitude.toFixed(6));
    setLongitude(point.longitude.toFixed(6));
    setAccuracy(undefined);
    setError('');
  }, []);

  function pasteCoordinates(event: ClipboardEvent<HTMLInputElement>) {
    if (pending) return;
    const pair = event.clipboardData.getData('text').trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
    if (!pair) return;
    event.preventDefault();
    const [, pastedLatitude, pastedLongitude] = pair;
    if (Math.abs(Number(pastedLatitude)) > 90 || Math.abs(Number(pastedLongitude)) > 180) {
      setError('Tọa độ nằm ngoài phạm vi hợp lệ. Kiểm tra lại vĩ độ và kinh độ.');
      return;
    }
    setLatitude(pastedLatitude); setLongitude(pastedLongitude); setAccuracy(undefined); setMapOpen(false); setError('');
  }

  return <fieldset className="branch-location">
    <legend><MapPin size={16} aria-hidden="true"/> {t("Vị trí chi nhánh")}</legend>
    <p className="muted">{t('Chọn điểm trên bản đồ, lấy vị trí hiện tại hoặc nhập tọa độ. Bán kính quanh ghim dùng để kiểm tra khách gọi món QR.')}</p>
    <div className="actions business-filters">
      <button className="plain" type="button" onClick={() => void locate()} disabled={pending}><LocateFixed size={17} aria-hidden="true"/>
        {pending ? t("Đang lấy vị trí…") : t("Ghim vị trí hiện tại")}</button>
      <button className="plain" type="button" aria-expanded={mapOpen} disabled={pending} onClick={() => setMapOpen(open => !open)}>
        <MapPin size={17} aria-hidden="true"/> {t(mapOpen ? 'Ẩn bản đồ' : 'Chọn trên bản đồ')}</button>
    </div>
    {error && <p className="error" role="alert">{t(error)}</p>}
    {mapOpen && <BranchPinMap pin={mapPin} radius={Number.isInteger(meters) && meters >= 20 && meters <= 2000 ? meters : 0} onChoose={choosePin}/>}
    <div className="form-grid form-grid-business">
      <label>{t("Vĩ độ")}<input name="latitude" type="number" step="any" min={-90} max={90} required={required || !!longitude} readOnly={pending}
        value={latitude} onPaste={pasteCoordinates} onChange={event => { setLatitude(event.target.value); setMapOpen(false); setAccuracy(undefined); setError(''); }}/></label>
      <label>{t("Kinh độ")}<input name="longitude" type="number" step="any" min={-180} max={180} required={required || !!latitude} readOnly={pending}
        value={longitude} onPaste={pasteCoordinates} onChange={event => { setLongitude(event.target.value); setMapOpen(false); setAccuracy(undefined); setError(''); }}/></label>
      <label>{t("Bán kính (m)")}<input name="radiusMeters" type="number" min={20} max={2000} step={1} required={required || !!(latitude && longitude)}
        value={radius} onChange={event => setRadius(event.target.value)}/></label>
    </div>
    <small className="muted">{t('Bạn có thể dán cả cặp tọa độ từ bản đồ vào ô Vĩ độ hoặc Kinh độ.')}</small>
    {accuracy !== undefined && <p className={accuracy >= meters ? 'notice' : 'muted'} role="status">
      {t('Sai số vị trí hiện tại khoảng {0} m.', accuracy)}{' '}
      {accuracy >= meters && t('Sai số bằng hoặc lớn hơn bán kính. Hãy thử lại ở nơi thoáng hoặc nhập tọa độ từ bản đồ.')}
    </p>}
  </fieldset>;
}
