import 'server-only';

export type BufferConfig = Readonly<{ apiKey: string; mode: 'draft' | 'live' }>;

export function readBufferConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): BufferConfig | null {
  const apiKey = env.BUFFER_API_KEY?.trim();
  if (!apiKey) return null;

  const production = env.APP_ENV === 'production' && env.NODE_ENV === 'production';
  const localOptIn = env.APP_ENV === 'development' && env.NODE_ENV === 'development'
    && env.BUFFER_ALLOW_LOCAL_LIVE === 'true';
  const live = env.BUFFER_LIVE_ENABLED === 'true' && (production || localOptIn);
  return { apiKey, mode: live ? 'live' : 'draft' };
}
