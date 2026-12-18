import Link from 'next/link';
import type { InterfaceLocale } from '@/features/interface-language/locale';
import { publicCopy } from './interface-copy';
import { publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';

export function BlogHeader({ section, article, siteTitle, locale = 'pt' }: { section: PublicSection; article?: boolean; siteTitle: string; locale?: InterfaceLocale }) {
  return <header className="portfolio-header">
    <ReadlineWordmark href={publicSectionPath('home')} current={section === 'home'} title={siteTitle} />
    <div className="portfolio-toolbar">
      <nav className="portfolio-nav" aria-label={publicCopy[locale].navigation}>
        {(['blog', 'projects', 'about'] as const).map((item) =>
          <Link key={item} href={publicSectionPath(item)}
            aria-current={section === item ? (article ? 'location' : 'page') : undefined}>{sectionLabel(item, locale)}</Link>)}
      </nav>
      <div className="portfolio-utilities"><ThemeToggle locale={locale} /></div>
    </div>
  </header>;
}
