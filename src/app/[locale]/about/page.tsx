import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from '@/features/blog/interface-copy';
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
  const [profile, locale] = await Promise.all([getPublicSiteProfile(), getInterfaceLocale()]);
  const original = aboutOriginal(profile);
  const lang = languageTag(original.locale);
  return <PublicShell section="about" locale={locale}>
    <div className="portfolio-reading">
      <SectionIntro section="about" locale={locale} />
      <h2 lang={lang}>{original.title}</h2>
      {original.bio.trim() ? <p className="profile-bio" lang={lang}>{original.bio}</p>
        : <p className="profile-bio">{publicCopy[locale].aboutPlaceholder}</p>}
      <SocialLinks profile={profile} locale={locale} />
    </div>
  </PublicShell>;
}
