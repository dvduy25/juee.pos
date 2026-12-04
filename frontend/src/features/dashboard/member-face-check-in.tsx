'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, ScanFace, Search, UserRound } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, State } from '@/components/business-ui';
import { useAction, useBusiness, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import { captureMemberFace, compareMemberFace } from '@/lib/member-face';
import { apiBlob } from '@/services/api-client';
import type { MemberList, Visit } from './members';

type Candidate = MemberList['members'][number];
const scanErrors = {
  mismatch: 'Khuôn mặt chưa khớp với ảnh hồ sơ. Hãy kiểm tra đúng hội viên rồi quét lại.',
  'invalid-reference': 'Ảnh hồ sơ cần có một khuôn mặt rõ. Hãy cập nhật ảnh hội viên rồi thử lại.',
  'no-face': 'Chưa thấy rõ khuôn mặt. Hãy nhìn thẳng vào camera và thử ở nơi đủ sáng.',
  'multiple-faces': 'Có nhiều khuôn mặt trong khung. Hãy để một người đứng trước camera.',
} as const;

export function MemberFaceCheckIn({ close, onCheckedIn }: { close: () => void; onCheckedIn: (visit: Visit) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [member, setMember] = useState<Candidate>();
  const members = useData<MemberList>(`/members?page=${page}&q=${encodeURIComponent(search)}`, undefined, !member);
  const version = member?.photo?.version;

  return <BusinessDialog title={t('Quét mặt hội viên')} close={close} pending={action.pending} className="member-face-dialog">
    {member && version ? <MemberFaceScanner key={`${member.id}:${version}`} memberId={member.id} version={version} name={member.name}
      code={member.code} pending={action.pending} back={() => { action.clearFeedback(); setMember(undefined); }} confirm={async () => {
        const visit = await action.send<Visit>(`/members/${member.id}/face-check-in`, { photoVersion: version }, { idempotent: true });
        if (visit) onCheckedIn(visit);
      }}/>
    : <>
      <label className="menu-search"><Search size={16} aria-hidden="true"/>
        <input type="search" aria-label={t('Tìm hội viên')} placeholder={t('Tên, số điện thoại hoặc mã')} value={search} maxLength={120}
          onChange={event => { setSearch(event.target.value); setPage(1); }}/>
      </label>
      <State query={members} empty={members.data?.members.length === 0}/>
      <div className="member-face-candidates">
        {members.data?.members.map(candidate => <div key={candidate.id} className="list-row service-list-row">
          <div><strong>{candidate.name}</strong><small>{candidate.phone} · <code>{candidate.code}</code></small>
            {!candidate.photo?.version && <small>{t('Chưa có ảnh hội viên')}</small>}</div>
          <button type="button" className="plain" disabled={!candidate.photo?.version}
            aria-label={t('Chọn hội viên {0}', candidate.name)} onClick={() => setMember(candidate)}>{t('Chọn')}</button>
        </div>)}
      </div>
      {(page > 1 || members.data?.members.length === 50) && <Pager page={page} full={members.data?.members.length === 50} onChange={setPage}/>}
    </>}
    {action.feedback}
  </BusinessDialog>;
}

function MemberFaceScanner({ memberId, version, name, code, pending, back, confirm }: {
  memberId: string; version: string; name: string; code: string; pending: boolean; back: () => void; confirm: () => Promise<void>;
}) {
  const { t } = useLanguage();
  const { root } = useBusiness();
  const reference = useRef<HTMLImageElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const photo = useQuery({
    queryKey: ['member-photo', root, memberId, version],
    queryFn: () => apiBlob(`${root}/members/${memberId}/photo`),
    staleTime: 60_000,
    gcTime: 60_000,
  });
  const [photoUrl, setPhotoUrl] = useState('');
  const [photoReady, setPhotoReady] = useState(false);
  const [photoError, setPhotoError] = useState(false);
  const [cameraRequested, setCameraRequested] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [scanError, setScanError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [matched, setMatched] = useState(false);

  useEffect(() => {
    if (!photo.data) return;
    const url = URL.createObjectURL(photo.data);
    setPhotoReady(false);
    setPhotoError(false);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.data]);

  useEffect(() => {
    if (!cameraRequested) return;
    const video = preview.current;
    if (!video) return;
    let closed = false;
    let stream: MediaStream | undefined;
    function stop() {
      closed = true;
      stream?.getTracks().forEach(track => track.stop());
      if (video) video.srcObject = null;
    }
    function reset() {
      stop();
      setCameraRequested(false);
      setCameraReady(false);
      setMatched(false);
    }
    async function open() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'user' }, width: { ideal: 640 } } });
        if (closed || !video?.closest('dialog')?.open) { stop(); return; }
        stream.getVideoTracks().forEach(track => track.addEventListener('ended', reset, { once: true }));
        video.srcObject = stream;
        await video.play();
        if (!closed) setCameraReady(true);
      } catch {
        if (closed) return;
        reset();
        setCameraError('Không mở được camera. Hãy kiểm tra quyền camera rồi thử lại.');
      }
    }
    void open();
    window.addEventListener('pagehide', reset);
    return () => { window.removeEventListener('pagehide', reset); stop(); };
  }, [cameraRequested]);

  async function scan() {
    if (scanning || pending || !cameraReady || !photoReady || !reference.current || !preview.current) return;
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
      if (result === 'match') setMatched(true);
      else setScanError(scanErrors[result]);
    } catch {
      setScanError('Chưa thể đối chiếu khuôn mặt. Hãy thử quét lại.');
    } finally { setScanning(false); }
  }

  return <>
    <div className="list-row service-list-row">
      <div><strong>{name}</strong><small><code>{code}</code></small></div>
      <button type="button" className="plain" onClick={back} disabled={pending}>{t('Đổi hội viên')}</button>
    </div>
    <div className="member-face-previews">
      <figure><div className="member-face-image">
        {photoUrl && !photoError ? <img ref={reference} src={photoUrl} alt={t('Ảnh hội viên')} onLoad={() => setPhotoReady(true)}
          onError={() => { setPhotoReady(false); setPhotoError(true); }}/>
          : <UserRound size={32} aria-hidden="true"/>}
      </div><figcaption>{t('Ảnh hội viên')}</figcaption></figure>
      <figure><div className="member-face-image">
        <video ref={preview} autoPlay muted playsInline aria-hidden="true" hidden={!cameraRequested}/>
        {!cameraReady && <Camera size={32} aria-hidden="true"/>}
      </div><figcaption>{t('Camera trực tiếp')}</figcaption></figure>
    </div>
    <State query={photo}/>
    {photoError && <p className="error" role="alert">{t('Không đọc được ảnh hội viên.')}</p>}
    {cameraError && <p className="error" role="alert">{t(cameraError)}</p>}
    {scanError && <p className="error" role="alert">{t(scanError)}</p>}
    {scanning && <p className="muted" role="status">{t('Đang đối chiếu khuôn mặt…')}</p>}
    {matched && cameraReady && <p className="success" role="status">{t('Khuôn mặt khớp với ảnh hồ sơ. Hãy kiểm tra và xác nhận check-in.')}</p>}
    <div className="actions member-face-actions">
      {!cameraReady ? <button type="button" className="button" disabled={cameraRequested || !photoReady || pending} onClick={() => {
        setCameraError(''); setScanError(''); setMatched(false); setCameraRequested(true);
      }}><Camera size={17} aria-hidden="true"/> {t(cameraRequested ? 'Đang mở camera…' : 'Mở camera')}</button>
      : <button type="button" className={matched ? 'plain' : 'button'} disabled={scanning || !photoReady || pending} onClick={() => void scan()}>
        <ScanFace size={17} aria-hidden="true"/> {t(matched || scanError ? 'Quét lại' : 'Quét mặt')}</button>}
      {matched && cameraReady && <button type="button" className="button" disabled={pending || scanning || !photoReady}
        onClick={() => void confirm()}>{t('Xác nhận check-in')}</button>}
    </div>
  </>;
}
