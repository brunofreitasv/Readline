import type { CookieOptions } from '@supabase/ssr';

type AuthCookieOptions = Pick<CookieOptions, 'httpOnly' | 'secure' | 'sameSite' | 'path'>;

export function validatedAuthOrigin(siteUrl: string): URL {
  let origin: URL;
  try {
    origin = new URL(siteUrl);
  } catch {
    throw new Error('SITE_URL must be a valid origin');
  }

  const loopback = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || origin.hostname === '[::1]';
  const isOriginOnly = origin.origin === siteUrl && origin.username === '' && origin.password === '';
  if (!isOriginOnly || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback))) {
    throw new Error('SITE_URL must be an HTTPS origin (HTTP is allowed only for loopback)');
  }

  return origin;
}

export function authCookieOptions(siteUrl: string): AuthCookieOptions {
  const origin = validatedAuthOrigin(siteUrl);
  return { httpOnly: true, secure: origin.protocol === 'https:', sameSite: 'lax', path: '/' };
}
