import type { BrowserContext } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import { integrationOrigin, requiredIntegrationEnv } from '../integration/fixtures';

export async function signInStudio(context: BrowserContext, baseURL: string, account: 'owner' | 'other'): Promise<void> {
  const app = new URL(baseURL);
  if (app.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(app.hostname)
    || app.username || app.password) {
    throw new Error('Studio tests require a loopback HTTP URL');
  }

  const sessionCookies = new Map<string, string>();
  const auth = createServerClient(integrationOrigin(), requiredIntegrationEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => Array.from(sessionCookies, ([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) sessionCookies.set(name, value);
      },
    },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
  });
  const prefix = `TEST_${account.toUpperCase()}`;
  const { data, error } = await auth.auth.signInWithPassword({
    email: requiredIntegrationEnv(`${prefix}_EMAIL`),
    password: requiredIntegrationEnv(`${prefix}_PASSWORD`),
  });
  if (error || !data.session || !sessionCookies.size) throw new Error('Check the credentials for the local Studio test account');

  await context.addCookies(Array.from(sessionCookies, ([name, value]) => ({ name, value, url: app.origin, sameSite: 'Lax' })));
}
