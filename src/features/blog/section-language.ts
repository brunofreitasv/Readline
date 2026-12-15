import type { Locale } from '@/features/articles/types';
import type { PublicResumeRelease } from '@/features/resume/service';
import type { getPublicSiteProfile } from '@/features/settings/service';
import type { PublicSection } from './metadata';

type SiteProfile = Awaited<ReturnType<typeof getPublicSiteProfile>>;

export function homepageOriginal(profile: SiteProfile, locale: Locale) {
  return profile.identity_source_locale && profile.identity_canonical
    ? { locale: profile.identity_source_locale, slogan: profile.identity_canonical.slogan }
    : { locale, slogan: profile[`slogan_${locale}`] };
}

export function aboutOriginal(profile: SiteProfile, locale: Locale) {
  return profile.profile_source_locale && profile.profile_canonical
    ? { locale: profile.profile_source_locale, ...profile.profile_canonical }
    : { locale, title: profile[`title_${locale}`], bio: profile[`bio_${locale}`] };
}

export function sectionLanguage(
  section: PublicSection, locale: Locale, profile: SiteProfile, resume: PublicResumeRelease | null,
): { canonicalLocale: Locale; paired: boolean; indexable: boolean } {
  const originalLocale = section === 'home' ? profile.identity_source_locale
    : section === 'about' ? profile.profile_source_locale
      : section === 'resume' && resume?.canonicalOnly ? resume.sourceLocale : null;
  return {
    canonicalLocale: originalLocale ?? locale,
    paired: originalLocale === null && (section !== 'resume' || !!resume),
    indexable: (section !== 'resume' || !!resume) && (originalLocale === null || originalLocale === locale),
  };
}
