import type { ReactNode } from 'react';
import { getPublicSiteProfile } from '@/features/settings/service';
import { BlogHeader } from './header';
import { publicFeedPath, publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import '@/app/portfolio.css';

type Profile = Awaited<ReturnType<typeof getPublicSiteProfile>>;

export async function PublicShell({ children, section, article }: {
  children: ReactNode; section: PublicSection; article?: boolean;
}) {
  const profile = await getPublicSiteProfile();
  const footerText = profile.footer_text ?? `Escrito por ${profile.profile_canonical?.title || profile.site_title}.`;
  return <div className="portfolio" lang="pt-BR">
    <a href="#portfolio-content" className="portfolio-skip">Ir para o conteúdo</a>
    <BlogHeader section={section} article={article} siteTitle={profile.site_title} />
    <main id="portfolio-content" tabIndex={-1}>{children}</main>
    <footer className="portfolio-footer">
      {footerText && <p>{footerText}</p>}
      <nav aria-label="Rodapé">
        <a href={publicSectionPath('resume')} aria-current={section === 'resume' ? 'page' : undefined}>Currículo</a>
        <a href={publicFeedPath} aria-label="Feed RSS">RSS</a>
      </nav>
    </footer>
  </div>;
}

export function SocialLinks({ profile, includeRss = false }: { profile: Profile; includeRss?: boolean }) {
  const links = [
    ['GitHub', profile.github_url],
    ['LinkedIn', profile.linkedin_url],
    ['RSS', includeRss ? publicFeedPath : ''],
  ].filter(([, url]) => url);
  if (!links.length) return null;
  return <nav className="portfolio-social" aria-label="Redes e feed">
    {links.map(([label, href]) => <a key={label} href={href}>{label} <span aria-hidden="true">↗</span></a>)}
  </nav>;
}

export function SectionIntro({ section, children }: { section: PublicSection; children?: ReactNode }) {
  return <div className="portfolio-section-intro"><h1>{sectionLabel(section)}</h1>{children && <p>{children}</p>}</div>;
}
