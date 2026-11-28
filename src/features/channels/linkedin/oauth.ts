import 'server-only';

import { z } from 'zod';

const scopes = ['openid', 'profile', 'w_member_social'];
const tokenResponse = z.object({
  access_token: z.string().min(1), expires_in: z.number().int().positive().max(365 * 24 * 60 * 60), scope: z.string(),
});
const memberResponse = z.object({ sub: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });

type OAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; key: Buffer };

export function readLinkedInKey(): Buffer | null {
  const encoded = process.env.LINKEDIN_TOKEN_KEY?.trim();
  if (!encoded || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 ? key : null;
}

export function readLinkedInOAuthConfig(): OAuthConfig | null {
  const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
  const key = readLinkedInKey();
  const origin = URL.parse(process.env.SITE_URL || 'http://localhost:3000');
  if (!clientId || !clientSecret || !key || !origin || origin.username || origin.password ||
    (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === 'localhost'))) return null;
  return { clientId, clientSecret, key, redirectUri: new URL('/api/linkedin/callback', origin).href };
}

export function buildLinkedInAuthorizationUrl(config: OAuthConfig, state: string): string {
  const url = new URL('https://www.linkedin.com/oauth/v2/authorization');
  url.search = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: config.redirectUri, state, scope: scopes.join(' '),
  }).toString();
  return url.href;
}

export async function exchangeLinkedInCode(config: OAuthConfig, code: string): Promise<{
  token: string; memberUrn: string; scopes: string[]; expiresAt: Date;
}> {
  const response = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri,
      client_id: config.clientId, client_secret: config.clientSecret }),
  });
  if (!response.ok) throw new Error('LINKEDIN_TOKEN_EXCHANGE_FAILED');
  const token = tokenResponse.safeParse(await response.json());
  if (!token.success) throw new Error('LINKEDIN_INVALID_TOKEN');
  const expiresAt = new Date(Date.now() + token.data.expires_in * 1000);
  const grantedScopes = [...new Set(token.data.scope.trim().split(/\s+/))];
  if (!scopes.every((scope) => grantedScopes.includes(scope))) throw new Error('LINKEDIN_SCOPE_MISSING');
  const profile = await fetch('https://api.linkedin.com/v2/userinfo', {
    headers: { Authorization: `Bearer ${token.data.access_token}` },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!profile.ok) throw new Error('LINKEDIN_PROFILE_FAILED');
  const member = memberResponse.safeParse(await profile.json());
  if (!member.success) throw new Error('LINKEDIN_INVALID_MEMBER');
  return { token: token.data.access_token, scopes: grantedScopes, expiresAt, memberUrn: `urn:li:person:${member.data.sub}` };
}
