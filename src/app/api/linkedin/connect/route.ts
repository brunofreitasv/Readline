import { NextResponse } from 'next/server';
import { requireOwner } from '@/features/auth/owner';
import { startLinkedInConnect } from '@/features/channels/linkedin/connection';
import { readLinkedInOAuthConfig } from '@/features/channels/linkedin/oauth';

export async function POST(request: Request) {
  const owner = await requireOwner();
  const config = readLinkedInOAuthConfig();
  if (!config) return NextResponse.redirect(new URL('/studio?linkedin=not_configured', request.url), 303);
  if (request.headers.get('origin') !== new URL(config.redirectUri).origin) {
    return new NextResponse(null, { status: 403 });
  }
  try {
    return NextResponse.redirect(await startLinkedInConnect(owner), 303);
  } catch {
    return NextResponse.redirect(new URL('/studio?linkedin=error', config.redirectUri), 303);
  }
}
