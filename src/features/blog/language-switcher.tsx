import Link from 'next/link';
import type { Locale, Revision } from '@/features/articles/types';
import { getPublishedTranslation } from './queries';
import { languageTag, localePath, publicSectionPath, type PublicSection } from './metadata';

export async function LanguageSwitcher({ locale, section, article }: { locale: Locale; section: PublicSection; article?: Revision }) {
  const other = locale === 'pt' ? 'en' : 'pt';
  const translation = article ? await getPublishedTranslation(article.articleId, other) : null;
  return <nav aria-label={locale === 'pt' ? 'Idioma' : 'Language'} className="language-switcher">
    {(['pt', 'en'] as const).map((language) => {
      const active = language === locale;
      const text = language.toUpperCase();
      if (article && !active && !translation) {
        return <span key={language} className="portfolio-language-unavailable">
          {text}<small>{locale === 'pt' ? 'Tradução indisponível' : 'Translation unavailable'}</small>
        </span>;
      }
      const href = article
        ? localePath(language, active ? article.slug : translation?.slug)
        : publicSectionPath(language, section);
      if (!active) return <a key={language} href={href} hrefLang={languageTag(language)}>{text}</a>;
      return <Link key={language} href={href} hrefLang={languageTag(language)} aria-current="true">{text}</Link>;
    })}
  </nav>;
}
