import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/auth/callback/route';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

describe('OAuth callback origin behind local TLS and deployment proxies', () => {
  it('redirects to the configured external HTTPS origin, not the internal listener port', async () => {
    vi.stubEnv('SITE_URL', 'https://localhost:3443');
    const response = await GET(new NextRequest('https://localhost:3000/auth/callback', {
      headers: { 'x-forwarded-host': 'localhost:3443', 'x-forwarded-proto': 'https' },
    }));
    expect(response.headers.get('location')).toBe('https://localhost:3443/login?error=auth');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('does not trust request-controlled hosts or an invalid external origin', async () => {
    vi.stubEnv('SITE_URL', 'https://test.example');
    const response = await GET(new NextRequest('https://wrong.example/auth/callback'));
    expect(response.headers.get('location')).toBe('https://test.example/login?error=auth');
    vi.stubEnv('SITE_URL', 'http://test.example');
    await expect(GET(new NextRequest('https://wrong.example/auth/callback'))).rejects.toThrow('SITE_URL');
  });
});
