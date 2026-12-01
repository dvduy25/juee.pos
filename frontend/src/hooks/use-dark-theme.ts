'use client';

import { useEffect, useState } from 'react';

const themeKey = 'juee-theme';

export function useDarkTheme() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    try { setDark(localStorage.getItem(themeKey) === 'dark'); } catch { /* Use the light theme if storage is unavailable. */ }
    const sync = (event: StorageEvent) => {
      if (event.key === themeKey) setDark(event.newValue === 'dark');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    try { localStorage.setItem(themeKey, next ? 'dark' : 'light'); } catch { /* The current screen can still switch themes. */ }
  }

  return { dark, toggleTheme };
}
