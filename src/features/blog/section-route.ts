import { notFound, permanentRedirect } from 'next/navigation';
import { canonicalSectionHref, type PublicSearchParams } from './archive-params';
import { publicSectionPath, type PublicSection } from './metadata';

export type PublicSectionProps = { params: Promise<{ locale: string }>; searchParams: Promise<PublicSearchParams> };

export function requireCanonicalSection(locale: string, section: PublicSection, params: PublicSearchParams): void {
  if (locale === 'en') permanentRedirect(canonicalSectionHref(publicSectionPath(section), params));
  if (locale !== 'pt') notFound();
}
