import { ThemeToggle } from '@/features/editorial/theme-toggle';
import { ReadlineWordmark } from '@/features/editorial/wordmark';
import { createClient } from '@/lib/supabase/server';
import Link from 'next/link';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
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
    <a className="studio-skip" href="#login-content">Pular para o conteúdo</a>
    <div className="login-panel">
      <header className="login-panel-header">
        <ReadlineWordmark href="/pt" />
        <ThemeToggle locale="pt" />
      </header>
      <main className="login-content" id="login-content" tabIndex={-1}>
        <h1>Acesso privado</h1>
        {error === 'logout' ? <p className="login-alert" role="alert">
          Não foi possível confirmar o encerramento da sessão. Volte ao estúdio e tente novamente.{' '}
          <Link href="/studio">Ir para o estúdio</Link>
        </p> : error && <p className="login-alert" role="alert">A conta não está autorizada.</p>}
        <form action={signIn}>
          <button className="studio-button studio-button--primary" type="submit">Entrar com Google</button>
        </form>
      </main>
    </div>
  </div>;
}
