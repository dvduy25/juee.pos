'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { AccessEmblem } from './access-emblem';

const waterSize = 208;
const waterCenter = waterSize / 2;
const rippleDuration = 950;

type Point = { x: number; y: number };
type Ripple = Point & { started: number };

export function AccessWater({ scene, interactive }: { scene: RefObject<HTMLElement | null>; interactive: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const host = scene.current;
    const context = element?.getContext('2d');
    if (!element || !host || !context) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let pointer: Point | undefined;
    let ripples: Ripple[] = [];
    let frame = 0;

    const draw = (time: number) => {
      frame = 0;
      context.clearRect(0, 0, waterSize, waterSize);
      const center = pointer;
      if (!center) return;

      element.style.transform = `translate(${center.x - waterCenter}px, ${center.y - waterCenter}px)`;
      ripples = ripples.filter(ripple => time - ripple.started < rippleDuration &&
        Math.hypot(ripple.x - center.x, ripple.y - center.y) < 78);

      for (const ripple of ripples) {
        const x = waterCenter + ripple.x - center.x;
        const y = waterCenter + ripple.y - center.y;
        const progress = Math.max(0, (time - ripple.started) / rippleDuration);
        const radius = 12 + 53 * progress;
        const distance = Math.hypot(ripple.x - center.x, ripple.y - center.y);
        context.globalAlpha = Math.min(1, progress * 7) * (1 - progress) ** 1.5 * (1 - distance / 78);
        const edge = context.createRadialGradient(x, y, radius - 5, x, y, radius + 5);
        edge.addColorStop(0, '#30256900');
        edge.addColorStop(.4, '#30256947');
        edge.addColorStop(.6, '#f4edff8a');
        edge.addColorStop(1, '#f4edff00');
        context.fillStyle = edge;
        context.beginPath();
        context.arc(x, y, radius + 5, 0, Math.PI * 2);
        context.fill();
      }

      if (ripples.length) frame = requestAnimationFrame(draw);
    };

    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || motion.matches || document.hidden) return;
      const bounds = host.getBoundingClientRect();
      const next = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      if (pointer && Math.hypot(next.x - pointer.x, next.y - pointer.y) < 2) return;
      pointer = next;

      const now = performance.now();
      const last = ripples.at(-1);
      if (!last || now - last.started >= 135 || Math.hypot(next.x - last.x, next.y - last.y) > 32) {
        ripples.push({ ...next, started: now });
      }
      if (!frame) frame = requestAnimationFrame(draw);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = undefined;
      ripples = [];
      context.clearRect(0, 0, waterSize, waterSize);
    };

    host.addEventListener('pointermove', move, { passive: true });
    host.addEventListener('pointerleave', stop);
    document.addEventListener('visibilitychange', stop);
    motion.addEventListener('change', stop);
    return () => {
      stop();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', stop);
      document.removeEventListener('visibilitychange', stop);
      motion.removeEventListener('change', stop);
    };
  }, [scene, interactive]);

  return <div className="access-water" aria-hidden="true">
    {interactive && <canvas ref={canvas} className="access-water-canvas" width={waterSize} height={waterSize}/>}
    <AccessEmblem/>
  </div>;
}
