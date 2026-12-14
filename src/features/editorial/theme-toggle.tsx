'use client';

import { useSyncExternalStore } from 'react';
import type { Locale } from '@/features/articles/types';

const preference = '(prefers-color-scheme: dark)';
const changeEvent = 'readline:editorial-theme';

function subscribe(notify: () => void) {
  const media = window.matchMedia(preference);
  media.addEventListener('change', notify);
  window.addEventListener(changeEvent, notify);
  return () => {
    media.removeEventListener('change', notify);
    window.removeEventListener(changeEvent, notify);
  };
}

function isDark() {
  const theme = document.documentElement.dataset.editorialTheme;
  return theme ? theme === 'dark' : window.matchMedia(preference).matches;
}

export function ThemeToggle({ locale }: { locale: Locale }) {
  const dark = useSyncExternalStore<boolean | null>(subscribe, isDark, () => null);
  const label = locale === 'pt'
    ? (dark ? 'Ativar tema claro' : 'Ativar tema escuro')
    : (dark ? 'Use light theme' : 'Use dark theme');

  function toggle() {
    const theme = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.editorialTheme = theme;
    try {
      localStorage.setItem('readline-editorial-theme', theme);
    } catch {
      // The current page can still use the selected theme without storage.
    }
    window.dispatchEvent(new Event(changeEvent));
  }

  return <button className="portfolio-theme" type="button" aria-label={label} title={label} disabled={dark === null} onClick={toggle}>
    {dark ? <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="12" cy="12" r="3.75" /><path d="M12 2v2.5m0 15V22M2 12h2.5m15 0H22M5 5l1.75 1.75m10.5 10.5L19 19M5 19l1.75-1.75m10.5-10.5L19 5" />
    </svg> : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M20.6 15.1A8.7 8.7 0 0 1 8.9 3.4a8.7 8.7 0 1 0 11.7 11.7Z" />
    </svg>}
  </button>;
}
