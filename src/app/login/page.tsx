import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';
import { createClient } from '@/lib/supabase/server';
import Link from 'next/link';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { studioCopy } from '@/features/interface-language/studio-copy';
import { getPublicSiteProfile } from '@/features/settings/service';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [{ error }, locale, { site_title }] = await Promise.all([searchParams, getInterfaceLocale(), getPublicSiteProfile()]);
  const copy = studioCopy[locale];
  async function signIn() {
    'use server';
    const client = await createClient();
    const callback = new URL('/auth/callback', process.env.SITE_URL ?? 'http://localhost:3000');
    const { data, error: authError } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: callback.toString() } });
    if (authError || !data.url) throw new Error('Google sign-in could not be started');
    const { redirect } = await import('next/navigation');
    redirect(data.url);
  }
  return <div className="studio-surface login-surface">
    <a className="studio-skip" href="#login-content">{copy.skip}</a>
    <div className="login-panel">
      <header className="login-panel-header">
        <ReadlineWordmark href="/pt" title={site_title} />
        <ThemeToggle locale={locale} />
      </header>
      <main className="login-content" id="login-content" tabIndex={-1}>
        <h1>{copy.signInTitle}</h1>
        {error === 'logout' ? <p className="login-alert" role="alert">
          {copy.logoutFailed}{' '}
          <Link href="/studio">{copy.studioLink}</Link>
        </p> : error && <p className="login-alert" role="alert">{copy.notAuthorized}</p>}
        <form action={signIn}>
          <button className="studio-button studio-button--primary" type="submit">{copy.signIn}</button>
        </form>
      </main>
    </div>
  </div>;
}
