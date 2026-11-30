'use client';

import { useLanguage } from '@/i18n/language';
import { LanguageSwitch } from '@/components/language-switch';
import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { Layers3 } from 'lucide-react';
import { FullscreenButton } from '@/components/fullscreen-button';

let previousFrame: { screen: string; width: number; height: number; viewport: number; leftAt: number } | undefined;

export function AuthScene({ title, description, interactive = false, size, step, back = false, arrival = false, focusTitle = false,
  headerAction, titleAside, children }: {
  title: string;
  description?: string;
  interactive?: boolean;
  size?: 'wide' | 'medium';
  step?: string;
  back?: boolean;
  arrival?: boolean;
  focusTitle?: boolean;
  headerAction?: ReactNode;
  titleAside?: ReactNode;
  children: ReactNode;
}) {
  const { homeHref, t } = useLanguage();
  const lastPointer = useRef<{ x: number; y: number; direction: number }>(null);
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const frame = card.current;
    if (!frame || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    const screen = window.location.pathname + (step ? '#' + step : '');
    const measure = () => ({
      width: frame.offsetWidth, height: frame.offsetHeight, viewport: document.documentElement.clientWidth,
    });
    let current = measure();
    const previous = previousFrame;
    previousFrame = undefined;
    if (previous && previous.screen !== screen && Date.now() - previous.leftAt < 10000 &&
      Math.abs(previous.viewport - current.viewport) <= 24 && current.width && current.height) {
      frame.style.setProperty('--access-start-width', String(previous.width / current.width));
      frame.style.setProperty('--access-start-height', String(previous.height / current.height));
    }
    // The outgoing card may already be detached by the time React runs cleanup.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => { current = measure(); });
    observer?.observe(frame);
    return () => {
      observer?.disconnect();
      if (current.width && current.height) previousFrame = { ...current, screen, leftAt: Date.now() };
    };
  }, [size, step]);

  useEffect(() => {
    if (focusTitle) heading.current?.focus();
  }, [focusTitle, step]);

  function moveCursorEffect(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== 'mouse') return;
    const page = event.currentTarget;
    const bounds = page.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const previous = lastPointer.current;
    let direction = previous?.direction ?? 0;
    if (previous && Math.hypot(x - previous.x, y - previous.y) > 1) {
      const movement = Math.atan2(y - previous.y, x - previous.x);
      const turn = 2 * (movement - direction);
      // Reversing along the same line keeps the two sides of the opening in place.
      direction += Math.atan2(Math.sin(turn), Math.cos(turn)) * .23;
    }
    lastPointer.current = { x, y, direction };
    page.style.setProperty('--access-pointer-x', `${x}px`);
    page.style.setProperty('--access-pointer-y', `${y}px`);
    page.style.setProperty('--access-direction', `${direction}rad`);
    page.style.setProperty('--access-shift-x', `${Math.sin(direction) * 10}px`);
    page.style.setProperty('--access-shift-y', `${-Math.cos(direction) * 10}px`);
    page.dataset.pointer = 'active';
  }

  return <main className={interactive ? 'access-page access-page-interactive' : 'access-page'}
    data-size={size}
    onPointerMove={interactive ? moveCursorEffect : undefined}
    onPointerLeave={interactive ? event => { lastPointer.current = null; delete event.currentTarget.dataset.pointer; } : undefined}>
    {interactive && <span className="access-cursor" aria-hidden="true"><span className="access-cursor-glow"/></span>}
    <header className="access-header" data-fullscreen-header>
      <a href={homeHref} className="access-brand" aria-label={t("JUEE POS, về trang giới thiệu")}>
        <span><Layers3 size={22} aria-hidden="true"/></span>JUEE POS
      </a>
      <div className="access-header-tools" data-fullscreen-actions><LanguageSwitch/><FullscreenButton/>{headerAction}</div>
    </header>
    <section ref={card} key={step} className="access-card" data-size={size}
      data-turn={arrival ? 'arrival' : back ? 'back' : 'forward'} aria-labelledby="access-title">
      <div className="access-sheet">
        <div className="access-sheet-content">
          <div className="access-title">
            <div>
              <h1 ref={heading} id="access-title" tabIndex={focusTitle ? -1 : undefined}>{title}</h1>
              {description && <p>{description}</p>}
            </div>
            {titleAside}
          </div>
          {children}
        </div>
      </div>
    </section>
  </main>;
}
