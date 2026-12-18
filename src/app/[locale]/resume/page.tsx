import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from '@/features/blog/interface-copy';
import { languageTag, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { resumeOriginal } from '@/features/blog/section-language';
import { requireCanonicalSection, type PublicSectionProps } from '@/features/blog/section-route';
import { ResumeContent } from '@/features/resume/resume-content';
import { getPublicResumeRelease } from '@/features/resume/service';
import '@/app/resume.css';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: PublicSectionProps) {
  return (await params).locale === 'pt' ? sectionMetadata('resume') : {};
}

export default async function Resume({ params, searchParams }: PublicSectionProps) {
  requireCanonicalSection((await params).locale, 'resume', await searchParams);
  const [release, locale] = await Promise.all([getPublicResumeRelease(), getInterfaceLocale()]);
  const original = resumeOriginal(release);
  return <PublicShell section="resume" locale={locale}>
    <div className="portfolio-reading">
      <SectionIntro section="resume" locale={locale} />
      {original ? <div lang={languageTag(original.locale)}><ResumeContent content={original.content} locale={original.locale} interfaceLocale={locale} /></div>
        : <p className="portfolio-muted">{publicCopy[locale].resume.unavailable}</p>}
    </div>
  </PublicShell>;
}
