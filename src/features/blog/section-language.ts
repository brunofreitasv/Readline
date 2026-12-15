import type { PublicResumeRelease } from '@/features/resume/service';
import type { getPublicSiteProfile } from '@/features/settings/service';
import { defaultSiteIdentity } from '@/features/settings/site-identity';

type SiteProfile = Awaited<ReturnType<typeof getPublicSiteProfile>>;

export function homepageOriginal(profile: SiteProfile) {
  if (profile.identity_source_locale && profile.identity_canonical) {
    return { locale: profile.identity_source_locale, slogan: profile.identity_canonical.slogan };
  }
  const pt = profile.slogan_pt.trim();
  const en = profile.slogan_en.trim();
  return en && en !== defaultSiteIdentity.slogan_en && (!pt || pt === defaultSiteIdentity.slogan_pt)
    ? { locale: 'en' as const, slogan: profile.slogan_en }
    : { locale: 'pt' as const, slogan: pt ? profile.slogan_pt : defaultSiteIdentity.slogan_pt };
}

export function aboutOriginal(profile: SiteProfile) {
  if (profile.profile_source_locale && profile.profile_canonical) {
    return { locale: profile.profile_source_locale, ...profile.profile_canonical };
  }
  const customPt = profile.bio_pt.trim() || (profile.title_pt.trim() && profile.title_pt.trim() !== 'Caderno técnico');
  const customEn = profile.bio_en.trim() || (profile.title_en.trim() && profile.title_en.trim() !== 'Technical notebook');
  return !customPt && customEn
    ? { locale: 'en' as const, title: profile.title_en, bio: profile.bio_en }
    : { locale: 'pt' as const, title: profile.title_pt, bio: profile.bio_pt };
}

export function resumeOriginal(release: PublicResumeRelease | null) {
  if (!release) return null;
  const meaningful = (locale: 'pt' | 'en') => {
    const value = release.content[locale];
    return !!value && !!(value.summary.trim() || value.experience.length || value.education.length || value.skills.length);
  };
  const alternate = release.sourceLocale === 'pt' ? 'en' : 'pt';
  // A paired release is still a single frozen publication with a recorded
  // original language. Use the other snapshot only if the original is empty.
  const locale = !release.canonicalOnly && !meaningful(release.sourceLocale) && meaningful(alternate)
    ? alternate : release.sourceLocale;
  const content = release.content[locale];
  return content ? { locale, content } : null;
}
