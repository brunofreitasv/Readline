import 'server-only';

import { headers } from 'next/headers';

export async function isSameOriginRequest(): Promise<boolean> {
  const requestHeaders = await headers();
  const origin = requestHeaders.get('origin');
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host');
  const protocol = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (!origin || !host) return false;
  try {
    const url = new URL(origin);
    return url.host.toLowerCase() === host.toLowerCase() && ['http:', 'https:'].includes(url.protocol)
      && (!protocol || url.protocol === `${protocol}:`);
  } catch { return false; }
}
