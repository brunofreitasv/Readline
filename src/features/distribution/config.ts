import 'server-only';

export type BufferConfig = Readonly<{ apiKey: string; mode: 'draft' | 'live' }>;

export function readBufferConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): BufferConfig | null {
  const apiKey = env.BUFFER_API_KEY?.trim();
  if (!apiKey) return null;

  const live = env.VERCEL_ENV === 'production' && env.BUFFER_LIVE_ENABLED === 'true';
  return { apiKey, mode: live ? 'live' : 'draft' };
}
