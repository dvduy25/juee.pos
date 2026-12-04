'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import { BusinessDialog } from '@/components/business-dialog';
import { Pager, State } from '@/components/business-ui';
import { FaceCheckPanel } from '@/components/face-check-panel';
import { useAction, useData } from '@/hooks/use-business';
import { useLanguage } from '@/i18n/language';
import type { MemberList, Visit } from './members';

type Candidate = MemberList['members'][number];

export function MemberFaceCheckIn({ close, onCheckedIn }: { close: () => void; onCheckedIn: (visit: Visit) => void }) {
  const { t } = useLanguage();
  const action = useAction();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [member, setMember] = useState<Candidate>();
  const members = useData<MemberList>(`/members?page=${page}&q=${encodeURIComponent(search)}`, undefined, !member);
  const version = member?.photo?.version;

  return <BusinessDialog title={t('Quét mặt hội viên')} close={close} pending={action.pending} className="member-face-dialog">
    {member && version ? <>
      <div className="list-row service-list-row">
        <div><strong>{member.name}</strong><small><code>{member.code}</code></small></div>
        <button type="button" className="plain" disabled={action.pending} onClick={() => { action.clearFeedback(); setMember(undefined); }}>
          {t('Đổi hội viên')}
        </button>
      </div>
      <FaceCheckPanel key={`${member.id}:${version}`} photoPath={`/members/${member.id}/photo`} photoVersion={version}
        photoLabel="Ảnh hội viên" confirmLabel="Xác nhận check-in" pending={action.pending} confirm={async () => {
          const visit = await action.send<Visit>(`/members/${member.id}/face-check-in`, { photoVersion: version }, { idempotent: true });
          if (visit) onCheckedIn(visit);
        }}/>
    </> : <>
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
