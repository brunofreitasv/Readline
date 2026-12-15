import { notFound } from 'next/navigation';
import { isLocale, languageTag, sectionMetadata } from '@/features/blog/metadata';
import { aboutOriginal } from '@/features/blog/section-language';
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
  const original = aboutOriginal(profile, locale);
  const pt = original.locale === 'pt';
  const lang = languageTag(original.locale);
  return <PublicShell locale={locale} section="about">
    <div className="portfolio-reading">
      <SectionIntro locale={locale} section="about" />
      <h2 lang={lang}>{original.title}</h2>
      <p className="profile-bio" lang={lang}>{original.bio.trim() || (pt
        ? 'Ensaios e notas sobre software, inteligência artificial e o trabalho de criar.'
        : 'Essays and notes on software, AI, and the work of building.')}</p>
      <SocialLinks locale={locale} profile={profile} />
    </div>
  </PublicShell>;
}
