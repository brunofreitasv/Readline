import 'server-only';

import type { PublicationUrlPolicy } from './event-schema';

type Environment = Readonly<Record<string, string | undefined>>;

function localLiveEnabled(env: Environment): boolean {
  return env.APP_ENV === 'development' && env.NODE_ENV === 'development'
    && env.BUFFER_ALLOW_LOCAL_LIVE === 'true' && env.BUFFER_LIVE_ENABLED === 'true';
}

export function bufferPublicationUrlPolicy(mode: BufferConfig['mode'], env: Environment = process.env): PublicationUrlPolicy {
  return mode === 'draft' ? 'draft' : localLiveEnabled(env) ? 'local-live' : 'live';
}

export type BufferConfig = Readonly<{ apiKey: string; mode: 'draft' | 'live' }>;

export function readBufferConfig(
  env: Environment = process.env,
): BufferConfig | null {
  const apiKey = env.BUFFER_API_KEY?.trim();
  if (!apiKey) return null;

  const production = env.APP_ENV === 'production' && env.NODE_ENV === 'production';
  const live = (production && env.BUFFER_LIVE_ENABLED === 'true') || localLiveEnabled(env);
  return { apiKey, mode: live ? 'live' : 'draft' };
}
