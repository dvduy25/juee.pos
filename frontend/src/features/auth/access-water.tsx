'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { AccessEmblem } from './access-emblem';

export function AccessMark() {
  return <span className="access-mark" aria-hidden="true"><i/><i/></span>;
}

export function AccessWater({ scene, interactive }: { scene: RefObject<HTMLElement | null>; interactive: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const host = scene.current;
    const context = element?.getContext('2d');
    if (!element || !host || !context) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let surface = new Float32Array(0);
    let previous = new Float32Array(0);
    let pixels: ImageData;
    let animation = 0;
    let lastFrame = 0;
    let lastDrop = 0;
    let lastPointer: { x: number; y: number } | undefined;

    function resize() {
      const { clientWidth, clientHeight } = element!;
      if (!clientWidth || !clientHeight) return;
      const scale = Math.min(144 / clientWidth, 112 / clientHeight);
      const columns = Math.max(18, Math.round(clientWidth * scale));
      const rows = Math.max(18, Math.round(clientHeight * scale));
      if (columns === width && rows === height) return;
      element!.width = width = columns;
      element!.height = height = rows;
      surface = new Float32Array(width * height);
      previous = new Float32Array(width * height);
      pixels = context!.createImageData(width, height);
    }

    function disturb(x: number, y: number, strength: number) {
      const centerX = Math.round(x);
      const centerY = Math.round(y);
      for (let row = Math.max(1, centerY - 2); row <= Math.min(height - 2, centerY + 2); row++) {
        for (let column = Math.max(1, centerX - 2); column <= Math.min(width - 2, centerX + 2); column++) {
          const distance = (row - centerY) ** 2 + (column - centerX) ** 2;
          surface[row * width + column] += Math.max(0, 1 - distance / 6) * strength;
        }
      }
    }

    function draw(time: number) {
      animation = requestAnimationFrame(draw);
      if (!width || time - lastFrame < 30) return;
      lastFrame = time;
      if (time - lastDrop > 1800) {
        lastDrop = time;
        disturb(width * (.62 + Math.sin(time * .0006) * .21), height * (.56 + Math.cos(time * .0008) * .26), .42);
      }

      const phase = time * .00135;
      const data = pixels.data;
      for (let y = 1; y < height - 1; y++) {
        const drift = Math.sin(y * .19 - phase) * 1.15;
        for (let x = 1; x < width - 1; x++) {
          const index = y * width + x;
          const across = surface[index - 1] + surface[index + 1];
          const down = surface[index - width] + surface[index + width];
          previous[index] = ((across + down) * .5 - previous[index]) * .969;
          const slope = (surface[index - 1] - surface[index + 1]) * .72 + (surface[index - width] - surface[index + width]) * .5;
          const current = Math.sin(x * .24 + y * .25 + drift + phase) + Math.cos(y * .2 - x * .18 + phase * .7) * .55;
          const light = slope * 125 + Math.max(0, current - .63) * 31;
          const pixel = index * 4;
          data[pixel] = light > 0 ? 219 : 31;
          data[pixel + 1] = light > 0 ? 242 : 26;
          data[pixel + 2] = light > 0 ? 255 : 91;
          data[pixel + 3] = Math.min(125, Math.abs(light));
        }
      }
      context!.putImageData(pixels, 0, 0);
      [surface, previous] = [previous, surface];
    }

    function move(event: PointerEvent) {
      if (event.pointerType === 'touch' || motion.matches || !width) return;
      const bounds = element!.getBoundingClientRect();
      const x = (event.clientX - bounds.left) * width / bounds.width;
      const y = (event.clientY - bounds.top) * height / bounds.height;
      if (lastPointer) {
        const distance = Math.hypot(x - lastPointer.x, y - lastPointer.y);
        if (distance < 2) return;
        disturb(x, y, Math.min(1.45, .72 + distance * .05));
      } else {
        disturb(x, y, .9);
      }
      lastPointer = { x, y };
    }

    function syncMotion() {
      cancelAnimationFrame(animation);
      if (motion.matches) context!.clearRect(0, 0, width, height);
      else if (!document.hidden) animation = requestAnimationFrame(draw);
    }

    const leave = () => { lastPointer = undefined; };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize);
    observer?.observe(element);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', syncMotion);
    motion.addEventListener('change', syncMotion);
    if (interactive) {
      host.addEventListener('pointermove', move, { passive: true });
      host.addEventListener('pointerleave', leave);
    }
    resize();
    syncMotion();
    return () => {
      cancelAnimationFrame(animation);
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', syncMotion);
      motion.removeEventListener('change', syncMotion);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
    };
  }, [scene, interactive]);

  return <div className="access-water" aria-hidden="true">
    <canvas ref={canvas} className="access-water-canvas"/>
    <AccessEmblem/>
  </div>;
}
