import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret } from '../../src/lib/crypto';
import { buildLinkedInAuthorizationUrl, exchangeLinkedInCode } from '../../src/features/channels/linkedin/oauth';

vi.mock('server-only', () => ({}));

const config = {
  clientId: 'client-id', clientSecret: 'client-secret', redirectUri: 'https://blog.example.test/api/linkedin/callback',
  key: Buffer.alloc(32, 42),
};

afterEach(() => vi.unstubAllGlobals());

describe('LinkedIn OAuth', () => {
  it('requests the authorization code and only the required scopes', () => {
    const url = new URL(buildLinkedInAuthorizationUrl(config, 'one-time-state'));
    expect(url.origin + url.pathname).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-id', redirect_uri: config.redirectUri,
      state: 'one-time-state', scope: 'openid profile w_member_social',
    });
  });

  it('uses the access token to get the subject from LinkedIn userinfo', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url === 'https://www.linkedin.com/oauth/v2/accessToken') {
        expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
          grant_type: 'authorization_code', code: 'test-code', redirect_uri: config.redirectUri,
        });
        return Response.json({ access_token: 'opaque-token', expires_in: 3600, scope: 'openid profile w_member_social' });
      }
      expect(url).toBe('https://api.linkedin.com/v2/userinfo');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer opaque-token');
      return Response.json({ sub: 'member_123' });
    });
    vi.stubGlobal('fetch', fetcher);
    const session = await exchangeLinkedInCode(config, 'test-code');
    expect(session.memberUrn).toBe('urn:li:person:member_123');
    expect(session.scopes).toEqual(['openid', 'profile', 'w_member_social']);
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('rejects a grant missing permission to publish', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'opaque-token', expires_in: 3600, scope: 'openid profile' })));
    await expect(exchangeLinkedInCode(config, 'test-code')).rejects.toThrow('LINKEDIN_SCOPE_MISSING');
  });

  it('tokens_never_returned in storage and cannot be moved to another owner', () => {
    const token = 'private-access-token';
    const sealed = encryptSecret(token, config.key, 'owner-one');
    expect(sealed).not.toContain(token);
    expect(encryptSecret(token, config.key, 'owner-one')).not.toBe(sealed);
    expect(decryptSecret(sealed, config.key, 'owner-one')).toBe(token);
    expect(() => decryptSecret(sealed, config.key, 'owner-two')).toThrow();
  });
});
