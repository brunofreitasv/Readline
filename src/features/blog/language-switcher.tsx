import Link from 'next/link';
import type { Locale, Revision } from '@/features/articles/types';
import { getPublishedTranslation } from './queries';
import { localePath } from './metadata';

export async function LanguageSwitcher({ locale, article }: { locale: Locale; article?: Revision }) {
  const other: Locale = locale === 'pt' ? 'en' : 'pt';
  const translation = article ? await getPublishedTranslation(article.articleId, other) : null;
  return <nav aria-label={locale === 'pt' ? 'Idioma' : 'Language'} className="language-switcher">
    {(['pt', 'en'] as const).map((language) => {
      const active = language === locale;
      const label = language.toUpperCase();
      if (article && !active && !translation) return <span key={language} aria-disabled="true"
        title={locale === 'pt' ? 'Tradução ainda indisponível' : 'Translation not published'}>{label}</span>;
      return <Link key={language} href={localePath(language, active ? article?.slug : translation?.slug)}
        aria-current={active ? 'page' : undefined}>{label}</Link>;
    })}
  </nav>;
}
