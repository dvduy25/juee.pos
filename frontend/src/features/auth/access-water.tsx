'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { AccessEmblem } from './access-emblem';

const waterSize = 408;
const waterCenter = waterSize / 2;
const rippleDuration = 900;
const stillRippleDuration = 2100;
const wakeDuration = 280;
const trailRadius = 144;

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
    let lastDraw = -Infinity;
    let lastMovement = -Infinity;
    let phaseStart = 0;

    const ring = (x: number, y: number, radius: number, width: number, opacity: number) => {
      const edge = context.createRadialGradient(x, y, radius - width, x, y, radius + width);
      edge.addColorStop(0, '#30256900');
      edge.addColorStop(.38, '#30256954');
      edge.addColorStop(.6, '#f4edffaa');
      edge.addColorStop(1, '#f4edff00');
      context.globalAlpha = opacity;
      context.fillStyle = edge;
      context.beginPath();
      context.arc(x, y, radius + width, 0, Math.PI * 2);
      context.fill();
    };

    const draw = (time: number) => {
      const center = pointer;
      if (!center) { frame = 0; return; }
      frame = requestAnimationFrame(draw);
      if (time - lastDraw < 24) return;
      lastDraw = time;
      context.clearRect(0, 0, waterSize, waterSize);

      const elapsed = Math.max(0, time - phaseStart);
      const wake = Math.max(0, 1 - Math.max(0, time - lastMovement) / wakeDuration);
      for (const offset of [0, .5]) {
        const progress = (elapsed / stillRippleDuration + offset) % 1;
        ring(waterCenter, waterCenter, 34 + 88 * progress, 7, .28 * Math.sin(Math.PI * progress));
        if (wake > 0) {
          const crest = (elapsed / 620 + offset) % 1;
          ring(waterCenter, waterCenter, 38 + 66 * crest, 12, .78 * wake * Math.sin(Math.PI * crest));
        }
      }

      ripples = ripples.filter(ripple => time - ripple.started < rippleDuration &&
        Math.hypot(ripple.x - center.x, ripple.y - center.y) < trailRadius);

      for (const ripple of ripples) {
        const x = waterCenter + ripple.x - center.x;
        const y = waterCenter + ripple.y - center.y;
        const progress = Math.max(0, (time - ripple.started) / rippleDuration);
        const distance = Math.hypot(ripple.x - center.x, ripple.y - center.y);
        const opacity = Math.min(1, .5 + progress * 7) * (1 - progress) ** 1.3 * (1 - (distance / trailRadius) ** 2);
        const radius = 32 + 112 * progress;
        ring(x, y, radius, 13, opacity);
        if (radius > 46) ring(x, y, radius - 24, 8, opacity * .55);
      }
    };

    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || motion.matches || document.hidden) return;
      const bounds = host.getBoundingClientRect();
      const next = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      if (pointer && Math.hypot(next.x - pointer.x, next.y - pointer.y) < 2) return;
      pointer = next;
      element.style.transform = `translate(${next.x - waterCenter}px, ${next.y - waterCenter}px)`;

      const now = performance.now();
      if (event.type === 'pointermove') {
        lastMovement = now;
        const last = ripples.at(-1);
        if (!last || now - last.started >= 78 || Math.hypot(next.x - last.x, next.y - last.y) > 28) {
          ripples.push({ ...next, started: now });
        }
      }
      if (!frame) {
        phaseStart = now;
        lastDraw = -Infinity;
        frame = requestAnimationFrame(draw);
      }
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = undefined;
      lastMovement = -Infinity;
      ripples = [];
      context.clearRect(0, 0, waterSize, waterSize);
    };

    host.addEventListener('pointerenter', move, { passive: true });
    host.addEventListener('pointermove', move, { passive: true });
    host.addEventListener('pointerleave', stop);
    document.addEventListener('visibilitychange', stop);
    motion.addEventListener('change', stop);
    return () => {
      stop();
      host.removeEventListener('pointerenter', move);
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
