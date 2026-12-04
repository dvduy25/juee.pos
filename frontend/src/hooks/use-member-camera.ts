'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type CameraStatus = 'idle' | 'opening' | 'ready' | 'error';

export function useMemberCamera(autoStart = false) {
  const preview = useRef<HTMLVideoElement>(null);
  const [active, setActive] = useState(autoStart);
  const [status, setStatus] = useState<CameraStatus>(autoStart ? 'opening' : 'idle');

  const start = useCallback(() => {
    setStatus('opening');
    setActive(true);
  }, []);

  const stop = useCallback(() => {
    setActive(false);
    setStatus('idle');
  }, []);

  useEffect(() => {
    const video = preview.current;
    if (!active || !video) return;
    let closed = false;
    let stream: MediaStream | undefined;

    function release() {
      closed = true;
      stream?.getTracks().forEach(track => track.stop());
      if (video) video.srcObject = null;
    }

    function interrupted() {
      release();
      stop();
    }

    async function open(target: HTMLVideoElement) {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'user' }, width: { ideal: 640 } } });
        if (closed || !target.isConnected || target.closest('dialog')?.open === false) { release(); return; }
        stream.getVideoTracks().forEach(track => track.addEventListener('ended', interrupted, { once: true }));
        target.srcObject = stream;
        await target.play();
        if (!closed) setStatus('ready');
      } catch {
        if (closed) return;
        release();
        setActive(false);
        setStatus('error');
      }
    }

    void open(video);
    window.addEventListener('pagehide', interrupted);
    return () => { window.removeEventListener('pagehide', interrupted); release(); };
  }, [active, stop]);

  return { preview, active, status, start, stop };
}
