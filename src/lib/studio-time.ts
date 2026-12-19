import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';

const timeZone = 'America/Sao_Paulo';

export function formatStudioTime(iso: string, locale: InterfaceLocale): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return '';

  const language = interfaceLanguageTag(locale);
  const date = new Intl.DateTimeFormat(language, {
    timeZone, day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(timestamp);
  const time = new Intl.DateTimeFormat(language, {
    timeZone, hour: '2-digit', minute: '2-digit', hour12: locale === 'en',
  }).format(timestamp);
  return locale === 'pt' ? date + ' às ' + time.replace(':', 'h') + ' (Brasília)' : date + ' at ' + time + ' (Brasília)';
}
