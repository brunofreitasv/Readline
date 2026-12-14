import { randomBytes } from 'node:crypto';

export function createSecurityNonce(): string {
  return randomBytes(16).toString('base64');
}

function httpOrigin(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
      return url;
    }
  } catch {
    // Leave an unconfigured or invalid origin out of the policy.
  }
}

export function strictTransportSecurity(siteUrl: string, production: boolean): string | undefined {
  return production && httpOrigin(siteUrl)?.protocol === 'https:' ? 'max-age=31536000' : undefined;
}

export function buildContentSecurityPolicy(
  nonce: string,
  { development, supabaseOrigin }: { development: boolean; supabaseOrigin: string },
): string {
  const authOrigin = httpOrigin(supabaseOrigin)?.origin;
  const formSources = ["'self'", authOrigin, 'https://accounts.google.com', 'https://www.linkedin.com'];
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'", // Existing React/editorial inline styles.
    "img-src 'self' https: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    'form-action ' + formSources.filter(Boolean).join(' '),
  ].join('; ');
}
