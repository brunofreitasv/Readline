import { describe, expect, it } from 'vitest';
import { authCookieOptions } from '../../src/lib/supabase/cookie-options';

describe('authCookieOptions', () => {
  it('uses secure host-only server session cookies for HTTPS origins', () => {
    expect(authCookieOptions('https://readline.example.test')).toEqual({
      httpOnly: true, secure: true, sameSite: 'lax', path: '/',
    });
  });

  it('allows HTTP only on loopback and keeps HTTPS loopback secure', () => {
    expect(authCookieOptions('http://127.0.0.1:3039').secure).toBe(false);
    expect(authCookieOptions('http://localhost:3000').secure).toBe(false);
    expect(authCookieOptions('https://localhost:3000').secure).toBe(true);
  });

  it.each(['', 'not a url', 'http://example.test', 'https://user:pass@example.test',
    'https://example.test/path', 'https://example.test?x=1', 'https://example.test/#x'])
  ('rejects invalid or unsafe origin %j', (origin) => {
    expect(() => authCookieOptions(origin)).toThrow();
  });
});
