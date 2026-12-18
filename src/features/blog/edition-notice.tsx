import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';
import { publicCopy } from './interface-copy';
import type { Locale } from '@/features/articles/types';
import { isHistoricalEdition, type PublishedArticle } from './edition';
import { localePath } from './metadata';

export function EditionNotice({ article, original, ambiguous, locale = 'pt' }: {
  article: PublishedArticle; original: { locale: Locale; slug: string } | null; ambiguous: boolean; locale?: InterfaceLocale;
}) {
  const copy = publicCopy[locale].edition;
  const lang = interfaceLanguageTag(locale);
  if (ambiguous) return <p className="portfolio-date" lang={lang}>{copy.ambiguous}</p>;
  if (!isHistoricalEdition(article)) return null;
  return <p className="portfolio-date" lang={lang}>
    {copy.historical}{article.editionKind === 'ai_translation' && ` ${copy.ai}`}{' '}
    {original ? <a href={localePath(original.locale, original.slug)}>{copy.original}</a>
      : <span>{copy.missing}</span>}
  </p>;
}
