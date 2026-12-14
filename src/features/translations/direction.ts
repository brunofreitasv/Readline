import type { Locale } from '@/features/articles/types';

export type PrepareStatus = 'missing' | 'stale' | 'needs_confirmation' | 'queued' | 'running' | 'ready' | 'failed';

export function oppositeLocale(source: Locale): Locale {
  return source === 'pt' ? 'en' : 'pt';
}
