import Link from 'next/link';
import { publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';

export function BlogHeader({ section, article, siteTitle }: { section: PublicSection; article?: boolean; siteTitle: string }) {
  return <header className="portfolio-header">
    <ReadlineWordmark href={publicSectionPath('home')} current={section === 'home'} title={siteTitle} />
    <div className="portfolio-toolbar">
      <nav className="portfolio-nav" aria-label="Navegação principal">
        {(['blog', 'projects', 'about'] as const).map((item) =>
          <Link key={item} href={publicSectionPath(item)}
            aria-current={section === item ? (article ? 'location' : 'page') : undefined}>{sectionLabel(item)}</Link>)}
      </nav>
      <div className="portfolio-utilities"><ThemeToggle locale="pt" /></div>
    </div>
  </header>;
}
