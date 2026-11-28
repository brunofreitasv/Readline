import { NextResponse } from 'next/server';
import { requireOwner } from '@/features/auth/owner';
import { completeLinkedInConnect } from '@/features/channels/linkedin/connection';
import { readLinkedInOAuthConfig } from '@/features/channels/linkedin/oauth';

export async function GET(request: Request) {
  const owner = await requireOwner();
  const url = new URL(request.url);
  const config = readLinkedInOAuthConfig();
  let notice = config ? 'error' : 'not_configured';
  if (config && url.searchParams.get('error') === 'user_cancelled_authorize') {
    notice = 'cancelled';
  } else if (config) {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (code && state) {
      try {
        await completeLinkedInConnect(owner, code, state);
        notice = 'connected';
      } catch {
        notice = 'error';
      }
    }
  }
  const response = NextResponse.redirect(new URL(`/studio?linkedin=${notice}`, config?.redirectUri ?? url), 303);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
