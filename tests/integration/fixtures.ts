import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function requiredIntegrationEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} for the local Supabase integration tests`);
  return value;
}

export function integrationOrigin(): string {
  const url = URL.parse(requiredIntegrationEnv('NEXT_PUBLIC_SUPABASE_URL'));
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Supabase integration tests require a loopback HTTP URL');
  }
  return url.origin;
}

export function integrationClient(keyName: string, tokenName?: string) {
  const url = integrationOrigin();
  const key = requiredIntegrationEnv(keyName);
  const authorization = tokenName ? { Authorization: `Bearer ${requiredIntegrationEnv(tokenName)}` } : undefined;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: authorization, fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
  });
}

export async function removeArticleFixture(admin: SupabaseClient, articleId: string) {
  const { error } = await admin.from('articles').delete().eq('id', articleId);
  if (error) throw error;
}

export async function requireIdleIntegrationQueue(admin: SupabaseClient) {
  const { data, error } = await admin.from('jobs').select('id').in('status', ['queued', 'running']).limit(1);
  if (error) throw error;
  if (data.length) throw new Error('Use a local test database without queued or running jobs');
}
