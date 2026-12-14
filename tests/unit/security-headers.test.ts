import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, createSecurityNonce, strictTransportSecurity } from '../../src/lib/security/headers';

describe('browser security policy', () => {
  const nonce = 'MTIzNDU2Nzg5MGFiY2RlZg==';
  const supabaseOrigin = 'https://fixture.example.test:8443';
  it('generates distinct nonces with at least 128 bits from the random source', () => {
    const values = Array.from({ length: 32 }, createSecurityNonce);
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) {
      expect(value).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      expect(Buffer.from(value, 'base64').length).toBeGreaterThanOrEqual(16);
    }
  });

  it('allows only the configured OAuth destinations and no production inline or eval script exceptions', () => {
    const directives = buildContentSecurityPolicy(nonce, { development: false, supabaseOrigin }).split('; ');
    expect(directives).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' https: data:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      `form-action 'self' ${supabaseOrigin} https://accounts.google.com https://www.linkedin.com`,
    ]);
  });

  it('allows the debugging runtime only in development', () => {
    const policy = buildContentSecurityPolicy(nonce, { development: true, supabaseOrigin: '' });
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`);
    expect(policy).toContain("form-action 'self' https://accounts.google.com https://www.linkedin.com");
  });

  it('only enables HSTS on a configured HTTPS production origin', () => {
    expect(strictTransportSecurity('https://site.example.test', true)).toBe('max-age=31536000');
    expect(strictTransportSecurity('https://site.example.test', false)).toBeUndefined();
    expect(strictTransportSecurity('http://localhost:3039', true)).toBeUndefined();
    expect(strictTransportSecurity('http://site.example.test', true)).toBeUndefined();
    expect(strictTransportSecurity('not-a-url', true)).toBeUndefined();
  });
});
