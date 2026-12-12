import { notFound } from 'next/navigation';
import { isLocale, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro, SocialLinks } from '@/features/blog/public-shell';
import { getPublicSiteProfile } from '@/features/settings/service';

type Props = { params: Promise<{ locale: string }> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return isLocale(locale) ? sectionMetadata(locale, 'about') : {};
}

export default async function About({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const profile = await getPublicSiteProfile();
  const pt = locale === 'pt';
  const bio = (pt ? profile.bio_pt : profile.bio_en).trim();
  return <PublicShell locale={locale} section="about">
    <div className="portfolio-reading">
      <SectionIntro locale={locale} section="about" />
      <p className="profile-bio">{bio || (pt
        ? 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.'
        : 'Essays and notes on software, AI, and the work of building.')}</p>
      <SocialLinks locale={locale} profile={profile} />
    </div>
  </PublicShell>;
}
