import { createClient } from '@/lib/supabase/server';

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
  return <main><h1>Acesso privado</h1>{error && <p role="alert">A conta não está autorizada.</p>}<form action={signIn}><button type="submit">Entrar com Google</button></form></main>;
}
