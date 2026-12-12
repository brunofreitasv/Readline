import Link from 'next/link';
import type { Locale, Revision } from '@/features/articles/types';
import { LanguageSwitcher } from './language-switcher';
import { publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import { ThemeToggle } from './theme-toggle';

export function BlogHeader({ locale, section, article }: { locale: Locale; section: PublicSection; article?: Revision }) {
  return <header className="portfolio-header">
    <Link className="portfolio-brand" href={publicSectionPath(locale, 'home')}
      aria-current={section === 'home' ? 'page' : undefined}>
      readline<span aria-hidden="true">.</span>
    </Link>
    <div className="portfolio-toolbar">
      <nav className="portfolio-nav" aria-label={locale === 'pt' ? 'Navegação principal' : 'Main navigation'}>
        {(['blog', 'projects', 'about'] as const).map((item) =>
          <Link key={item} href={publicSectionPath(locale, item)}
            aria-current={section === item ? (article ? 'location' : 'page') : undefined}>{sectionLabel(locale, item)}</Link>)}
      </nav>
      <div className="portfolio-utilities">
        <LanguageSwitcher locale={locale} section={section} article={article} />
        <ThemeToggle locale={locale} />
      </div>
    </div>
  </header>;
}
