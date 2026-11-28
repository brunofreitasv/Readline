import Link from 'next/link';
import type { Locale, Revision } from '@/features/articles/types';
import { getSiteProfile } from '@/features/settings/service';
import { LanguageSwitcher } from './language-switcher';

export async function BlogHeader({ locale, article }: { locale: Locale; article?: Revision }) {
  const profile = await getSiteProfile();
  return <header className="site-header">
    <Link className="wordmark" href={`/${locale}`}>{locale === 'pt' ? profile.title_pt : profile.title_en}</Link>
    <div className="header-links">
      <Link href={`/${locale}/about`}>{locale === 'pt' ? 'Sobre' : 'About'}</Link>
      <LanguageSwitcher locale={locale} article={article} />
    </div>
  </header>;
}
