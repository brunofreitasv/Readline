import Link from 'next/link';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';
import { StudioNavigation } from './navigation';
import { signOutAction } from '@/features/auth/actions';
import { getPublicSiteProfile } from '@/features/settings/service';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { studioCopy } from '@/features/interface-language/studio-copy';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const { browser_title } = await getPublicSiteProfile();
  return { title: { absolute: `Studio · ${browser_title}` } };
}

export default async function StudioLayout({ children }: { children: ReactNode }) {
  const [{ site_title }, locale] = await Promise.all([getPublicSiteProfile(), getInterfaceLocale()]);
  const copy = studioCopy[locale];
  return <div className="studio-surface">
    <a className="studio-skip" href="#studio-content">{copy.skip}</a>
    <header className="studio-header">
      <div className="studio-header-inner">
        <div className="studio-identity">
          <ReadlineWordmark href="/studio" title={site_title} />
          <Link className="studio-publication-link" href="/pt">{copy.publication}</Link>
        </div>
        <StudioNavigation />
        <div className="studio-session-controls">
          <ThemeToggle locale={locale} />
          <form action={signOutAction}>
            <button className="studio-button" type="submit">{copy.exit}</button>
          </form>
        </div>
      </div>
    </header>
    {children}
  </div>;
}
