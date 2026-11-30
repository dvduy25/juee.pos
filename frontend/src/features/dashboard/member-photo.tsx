'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserRound } from 'lucide-react';
import { useBusiness } from '@/hooks/use-business';
import { apiBlob } from '@/services/api-client';

export function MemberPhoto({ memberId, version, size, alt = '' }: {
  memberId: string; version?: string; size?: 'large' | 'portrait'; alt?: string;
}) {
  const { root } = useBusiness();
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState('');
  const photo = useQuery({
    queryKey: ['member-photo', root, memberId, version],
    queryFn: () => apiBlob(`${root}/members/${memberId}/photo`),
    enabled: !!version && visible,
    staleTime: 60 * 1000,
    gcTime: 60 * 1000,
  });

  useEffect(() => {
    const element = ref.current;
    if (!element || !version || visible) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '120px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [version, visible]);
  useEffect(() => {
    if (!photo.data) { setSrc(''); return; }
    const url = URL.createObjectURL(photo.data);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.data]);

  return <span ref={ref} className={size ? `member-avatar member-avatar-${size}` : 'member-avatar'} aria-hidden={alt ? undefined : true}>
    {src ? <img src={src} alt={alt}/> : <UserRound size={size ? 40 : 22} aria-hidden="true"/>}
  </span>;
}
