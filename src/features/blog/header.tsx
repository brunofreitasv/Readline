import Link from 'next/link';
import type { PublishedArticle } from './edition';
import type { Locale } from '@/features/articles/types';
import { LanguageSwitcher } from './language-switcher';
import { publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';

export function BlogHeader({ locale, section, article, siteTitle, paired, singleResume }: { locale: Locale; section: PublicSection; article?: PublishedArticle; siteTitle: string; paired: boolean; singleResume: boolean }) {
  return <header className="portfolio-header">
    <ReadlineWordmark href={publicSectionPath(locale, 'home')} current={section === 'home'} title={siteTitle} />
    <div className="portfolio-toolbar">
      <nav className="portfolio-nav" aria-label={locale === 'pt' ? 'Navegação principal' : 'Main navigation'}>
        {(['blog', 'projects', 'about'] as const).map((item) =>
          <Link key={item} href={publicSectionPath(locale, item)}
            aria-current={section === item ? (article ? 'location' : 'page') : undefined}>{sectionLabel(locale, item)}</Link>)}
      </nav>
      <div className="portfolio-utilities">
        <LanguageSwitcher locale={locale} section={section} article={article} paired={paired} singleResume={singleResume} />
        <ThemeToggle locale={locale} />
      </div>
    </div>
  </header>;
}
