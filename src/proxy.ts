import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { buildContentSecurityPolicy, createSecurityNonce } from './lib/security/headers';
import { authCookieOptions } from './lib/supabase/cookie-options';

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const studio = pathname === '/studio' || pathname.startsWith('/studio/');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const nonce = createSecurityNonce();
  const policy = buildContentSecurityPolicy(nonce, {
    development: process.env.NODE_ENV === 'development',
    supabaseOrigin: url ?? '',
  });

  const forward = () => {
    const headers = new Headers(request.headers);
    headers.set('x-readline-language', pathname === '/en' || pathname.startsWith('/en/') ? 'en-US' : 'pt-BR');
    headers.set('x-nonce', nonce);
    // Next reads the request policy when noncing its own script tags.
    headers.set('Content-Security-Policy', policy);
    const next = NextResponse.next({ request: { headers } });
    next.headers.set('Content-Security-Policy', policy);
    return next;
  };
  let response = forward();
  if (!studio) return response;

  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase is not configured');
  const cookieOptions = authCookieOptions(process.env.SITE_URL ?? '');
  const client = createServerClient(url, key, {
    cookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(values) {
        for (const { name, value } of values) request.cookies.set(name, value);
        // Forward refreshed cookies to the renderer with the same CSP and locale.
        const next = forward();
        for (const cookie of response.cookies.getAll()) next.cookies.set(cookie);
        for (const { name, value, options } of values) next.cookies.set(name, value, options);
        response = next;
      },
    },
  });
  await client.auth.getUser();
  return response;
}

export const config = {
  // Exclude known non-documents, not whole app namespaces: an unknown API,
  // font, or callback path can render an HTML 404 through the root layout.
  matcher: ['/((?!auth/callback$|_next/static/|_next/image$|fonts/(?:(?:dm-sans|geist|dm-mono-400|dm-mono-500|source-serif-4|jetbrains-mono|geist-mono)\\.woff2|(?:dm-sans|geist|dm-mono|source-serif-4|jetbrains-mono|geist-mono)-OFL\\.txt)$|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|(?:pt|en)/rss\\.xml$).*)'],
};
