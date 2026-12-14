import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Locale, Revision } from '@/features/articles/types';
import { getPublicSiteProfile } from '@/features/settings/service';
import { BlogHeader } from './header';
import { languageTag, publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import '@/app/portfolio.css';

type Profile = Awaited<ReturnType<typeof getPublicSiteProfile>>;

export async function PublicShell({ children, locale, section, article }: {
  children: ReactNode; locale: Locale; section: PublicSection; article?: Revision;
}) {
  const pt = locale === 'pt';
  const profile = await getPublicSiteProfile();
  return <div className="portfolio" lang={languageTag(locale)}>
    <a href="#portfolio-content" className="portfolio-skip">{pt ? 'Ir para o conteúdo' : 'Skip to content'}</a>
    <BlogHeader locale={locale} section={section} article={article} siteTitle={profile.site_title} />
    <main id="portfolio-content" tabIndex={-1}>{children}</main>
    <footer className="portfolio-footer">
      <p>{pt ? 'Publicação independente sobre software, inteligência e engenharia.'
        : 'Independent writing on software, intelligence and engineering.'}</p>
      <nav aria-label={pt ? 'Rodapé' : 'Footer'}>
        <Link href={publicSectionPath(locale, 'resume')} aria-current={section === 'resume' ? 'page' : undefined}>
          {sectionLabel(locale, 'resume')}
        </Link>
        <a href={`/${locale}/rss.xml`} aria-label={pt ? 'Feed RSS em português' : 'English RSS feed'}>RSS</a>
      </nav>
    </footer>
  </div>;
}

export function SocialLinks({ locale, profile, includeRss = false }: { locale: Locale; profile: Profile; includeRss?: boolean }) {
  const links = [
    ['GitHub', profile.github_url],
    ['LinkedIn', profile.linkedin_url],
    ['RSS', includeRss ? `/${locale}/rss.xml` : ''],
  ].filter(([, url]) => url);
  if (!links.length) return null;
  return <nav className="portfolio-social" aria-label={locale === 'pt' ? 'Redes e feed' : 'Social links and feed'}>
    {links.map(([label, href]) => <a key={label} href={href}>{label} <span aria-hidden="true">↗</span></a>)}
  </nav>;
}

export function SectionIntro({ locale, section, children }: { locale: Locale; section: PublicSection; children?: ReactNode }) {
  return <div className="portfolio-section-intro"><h1>{sectionLabel(locale, section)}</h1>{children && <p>{children}</p>}</div>;
}
