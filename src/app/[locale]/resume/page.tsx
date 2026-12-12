import { notFound } from 'next/navigation';
import { isLocale, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { ResumeContent } from '@/features/resume/resume-content';
import { getPublicResume } from '@/features/resume/service';
import '@/app/resume.css';

type Props = { params: Promise<{ locale: string }> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return isLocale(locale) ? sectionMetadata(locale, 'resume') : {};
}

export default async function Resume({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const content = await getPublicResume(locale);
  return <PublicShell locale={locale} section="resume">
    <div className="portfolio-reading">
      <SectionIntro locale={locale} section="resume" />
      {content ? <ResumeContent content={content} locale={locale} /> : <p className="portfolio-muted">
        {locale === 'pt' ? 'O currículo ainda não está disponível.' : 'The résumé is currently unavailable.'}
      </p>}
    </div>
  </PublicShell>;
}
