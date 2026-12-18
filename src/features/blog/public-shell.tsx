import type { ReactNode } from 'react';
import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from './interface-copy';
import { getPublicSiteProfile } from '@/features/settings/service';
import { BlogHeader } from './header';
import { publicFeedPath, publicSectionPath, sectionLabel, type PublicSection } from './metadata';
import '@/app/portfolio.css';

type Profile = Awaited<ReturnType<typeof getPublicSiteProfile>>;

export async function PublicShell({ children, section, article, locale }: {
  children: ReactNode; section: PublicSection; article?: boolean; locale?: InterfaceLocale;
}) {
  const [profile, language] = await Promise.all([getPublicSiteProfile(), locale ?? getInterfaceLocale()]);
  const copy = publicCopy[language];
  const footerText = profile.footer_text ?? copy.byline(profile.profile_canonical?.title || profile.site_title);
  return <div className="portfolio" lang={interfaceLanguageTag(language)}>
    <a href="#portfolio-content" className="portfolio-skip">{copy.skip}</a>
    <BlogHeader section={section} article={article} siteTitle={profile.site_title} locale={language} />
    <main id="portfolio-content" tabIndex={-1}>{children}</main>
    <footer className="portfolio-footer">
      {footerText && <p>{footerText}</p>}
      <nav aria-label={copy.footer}>
        <a href={publicSectionPath('resume')} aria-current={section === 'resume' ? 'page' : undefined}>{sectionLabel('resume', language)}</a>
        <a href={publicFeedPath} target="_blank" rel="noopener noreferrer" aria-label={copy.rss} title={copy.newTab}>
          RSS <span aria-hidden="true">↗</span>
        </a>
      </nav>
    </footer>
  </div>;
}

export function SocialLinks({ profile, includeRss = false, locale = 'pt' }: { profile: Profile; includeRss?: boolean; locale?: InterfaceLocale }) {
  const links = [
    ['GitHub', profile.github_url],
    ['LinkedIn', profile.linkedin_url],
    ['RSS', includeRss ? publicFeedPath : ''],
  ].filter(([, url]) => url);
  if (!links.length) return null;
  return <nav className="portfolio-social" aria-label={publicCopy[locale].socials}>
    {links.map(([label, href]) => <a key={label} href={href} target="_blank" rel="noopener noreferrer" title={publicCopy[locale].newTab}>
      {label} <span aria-hidden="true">↗</span>
    </a>)}
  </nav>;
}

export function SectionIntro({ section, children, locale = 'pt' }: { section: PublicSection; children?: ReactNode; locale?: InterfaceLocale }) {
  return <div className="portfolio-section-intro"><h1>{sectionLabel(section, locale)}</h1>{children && <p>{children}</p>}</div>;
}
