import { languageTag, sectionMetadata } from '@/features/blog/metadata';
import { aboutOriginal } from '@/features/blog/section-language';
import { PublicShell, SectionIntro, SocialLinks } from '@/features/blog/public-shell';
import { requireCanonicalSection, type PublicSectionProps } from '@/features/blog/section-route';
import { getPublicSiteProfile } from '@/features/settings/service';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: PublicSectionProps) {
  return (await params).locale === 'pt' ? sectionMetadata('about') : {};
}

export default async function About({ params, searchParams }: PublicSectionProps) {
  requireCanonicalSection((await params).locale, 'about', await searchParams);
  const profile = await getPublicSiteProfile();
  const original = aboutOriginal(profile);
  const lang = languageTag(original.locale);
  return <PublicShell section="about">
    <div className="portfolio-reading">
      <SectionIntro section="about" />
      <h2 lang={lang}>{original.title}</h2>
      <p className="profile-bio" lang={lang}>{original.bio.trim() ? original.bio : (original.locale === 'pt'
        ? 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.'
        : 'Essays and notes on software, AI, and the work of building.')}</p>
      <SocialLinks profile={profile} />
    </div>
  </PublicShell>;
}
