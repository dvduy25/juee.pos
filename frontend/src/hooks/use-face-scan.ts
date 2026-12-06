'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { captureMemberFace, identifyMemberFace, loadFaceEngine, memberFaceTemplate, type FaceIdentification } from '@/lib/member-face';
import { apiBlob, ApiError } from '@/services/api-client';

export type FaceReference = { id: string; name: string; photoVersion: string; photoPath: string };
type Descriptor = NonNullable<Awaited<ReturnType<typeof memberFaceTemplate>>>;
export type FaceProfile = FaceReference & { descriptor: Descriptor };
type ScanHint = FaceIdentification<FaceProfile>['status'] | 'waiting';

async function loadTemplate(path: string, signal: AbortSignal) {
  let blob: Blob;
  try { blob = await apiBlob(path); }
  catch (error) {
    if (error instanceof ApiError && error.status === 404) return;
    throw error;
  }
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    if (!await image.decode().then(() => true, () => false)) return;
    signal.throwIfAborted();
    const frame = captureMemberFace(image);
    if (frame) return memberFaceTemplate(frame);
  } finally { URL.revokeObjectURL(url); }
}

export function useFaceProfiles(key: readonly string[], enabled: boolean, list: (signal: AbortSignal) => AsyncIterable<FaceReference>) {
  const known = useRef(new Map<string, { version: string; descriptor?: Descriptor }>());
  return useQuery({
    queryKey: key,
    enabled, gcTime: 0, refetchInterval: 90_000, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const profiles: FaceProfile[] = [];
      const latest = new Map<string, { version: string; descriptor?: Descriptor }>();
      void loadFaceEngine().catch(() => undefined);
      for await (const reference of list(signal)) {
        signal.throwIfAborted();
        const cached = known.current.get(reference.photoPath);
        const descriptor = cached?.version === reference.photoVersion ? cached.descriptor : await loadTemplate(reference.photoPath, signal);
        latest.set(reference.photoPath, { version: reference.photoVersion, descriptor });
        if (descriptor) profiles.push({ ...reference, descriptor });
      }
      signal.throwIfAborted();
      known.current = latest;
      return profiles;
    },
  });
}

export function useFaceScan({ preview, ready, profiles, busy, reset, review, match, scanVersion }: {
  preview: RefObject<HTMLVideoElement | null>; ready: boolean; profiles?: FaceProfile[]; busy: () => boolean;
  reset: (changedPerson: boolean) => void; review?: (profile: FaceProfile) => void; match: (profile: FaceProfile) => void; scanVersion?: number;
}) {
  const [hint, setHint] = useState<ScanHint>('waiting');
  const [failed, setFailed] = useState(false);
  const current = useRef({ profiles, busy, reset, review, match });
  current.current = { profiles, busy, reset, review, match };

  useEffect(() => {
    if (!ready) return;
    let closed = false;
    let timer: number;
    let candidate = '';
    let missed = 0;
    let seen = 0;
    let confident = 0;
    let stage: 'waiting' | 'review' | 'submitted' = 'waiting';
    async function scan() {
      try {
        const video = preview.current;
        const profiles = current.current.profiles;
        if (current.current.busy() || !video?.srcObject || !profiles || document.visibilityState !== 'visible') return;
        const stream = video.srcObject;
        const frame = captureMemberFace(video);
        if (!frame) return;
        const result = await identifyMemberFace(frame, profiles);
        if (closed || video.srcObject !== stream || profiles !== current.current.profiles || current.current.busy()) return;
        setFailed(false);
        setHint(result.status);
        if (!('profile' in result)) {
          if (result.status === 'multiple-faces' || result.status === 'ambiguous' || ++missed >= 2) {
            candidate = '';
            seen = confident = 0;
            stage = 'waiting';
            current.current.reset(false);
          }
          return;
        }
        missed = 0;
        if (candidate !== result.profile.id) {
          candidate = result.profile.id;
          seen = confident = 0;
          stage = 'waiting';
          current.current.reset(true);
        }
        seen++;
        if (result.status === 'match') confident++;
        else confident = 0;
        if (confident >= 2 && stage !== 'submitted') {
          stage = 'submitted';
          current.current.match(result.profile);
        } else if (seen >= 2 && stage === 'waiting') {
          stage = 'review';
          current.current.review?.(result.profile);
        }
      } catch {
        if (!closed) setFailed(true);
      } finally {
        if (!closed) timer = window.setTimeout(scan, candidate && stage !== 'submitted' ? 120 : 280);
      }
    }
    void scan();
    return () => { closed = true; window.clearTimeout(timer); setHint('waiting'); setFailed(false); };
  }, [preview, ready, scanVersion]);

  return { hint, failed };
}
