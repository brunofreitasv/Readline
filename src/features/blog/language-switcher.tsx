import Link from 'next/link';
import type { Locale } from '@/features/articles/types';
import { editionRelation, type PublishedArticle } from './edition';
import { getPublishedTranslation } from './queries';
import { languageTag, localePath, publicSectionPath, type PublicSection } from './metadata';

export async function LanguageSwitcher({ locale, section, article, paired, singleResume }: { locale: Locale; section: PublicSection; article?: PublishedArticle; paired: boolean; singleResume: boolean }) {
  const other = locale === 'pt' ? 'en' : 'pt';
  const translation = article ? await getPublishedTranslation(article.articleId, other) : null;
  const relation = article ? editionRelation(article, translation) : paired ? 'current' : 'unrelated';
  return <nav aria-label={locale === 'pt' ? 'Idioma' : 'Language'} className="language-switcher">
    {(['pt', 'en'] as const).map((language) => {
      const active = language === locale;
      const text = language.toUpperCase();
      if (!active && ((article && !translation) || singleResume)) {
        return <span key={language} className="portfolio-language-unavailable">
          {text}<small>{locale === 'pt' ? 'Tradução indisponível' : 'Translation unavailable'}</small>
        </span>;
      }
      const href = article
        ? localePath(language, active ? article.slug : translation?.slug)
        : publicSectionPath(language, section);
      if (!active) return <a key={language} href={href} hrefLang={relation === 'current' ? languageTag(language) : undefined}>{text}
        {relation === 'stale' && !article?.sourceRevisionId && <small>{locale === 'pt' ? 'Edição anterior' : 'Previous edition'}</small>}
      </a>;
      return <Link key={language} href={href} hrefLang={relation === 'current' ? languageTag(language) : undefined} aria-current="true">{text}</Link>;
    })}
  </nav>;
}
