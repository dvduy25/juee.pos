'use client';

import { useLanguage } from '@/i18n/language';
import { LanguageSwitch } from '@/components/language-switch';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { FullscreenButton } from '@/components/fullscreen-button';
import { useDarkTheme } from '@/hooks/use-dark-theme';
import { AccessMark } from './access-emblem';
import { AccessWater } from './access-water';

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
  const { dark, toggleTheme } = useDarkTheme();
  const scene = useRef<HTMLElement>(null);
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

  return <main ref={scene} className={dark ? 'access-page dark' : 'access-page'} data-size={size}>
    <AccessWater scene={scene} interactive={interactive}/>
    <header className="access-header" data-fullscreen-header>
      <a href={homeHref} className="access-brand" aria-label={t(homeHref === '/dashboard' ?
        "JUEE POS, về quầy bán hàng" : "JUEE POS, về trang giới thiệu")}>
        <AccessMark/> JUEE POS
      </a>
      <div className="access-header-tools" data-fullscreen-actions data-header-action={headerAction ? '' : undefined}>
        <LanguageSwitch/>
        <button className="plain access-theme-toggle" type="button" aria-label={t("Giao diện tối")} aria-pressed={dark}
          title={t(dark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối")} onClick={toggleTheme}>
          {dark ? <Sun size={18} aria-hidden="true"/> : <Moon size={18} aria-hidden="true"/>}
        </button>
        <FullscreenButton/>
        {headerAction}
      </div>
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
