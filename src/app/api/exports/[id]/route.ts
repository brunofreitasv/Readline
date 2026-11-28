import { requireOwner } from '@/features/auth/owner';
import { exportVersion } from '@/features/channels/export';
import { getChannelVersion } from '@/features/channels/service';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const owner = await requireOwner();
  const { id } = await context.params;
  const url = new URL(request.url);
  const format = url.searchParams.get('format') === 'html' ? 'html' : 'md';
  const [version, content] = await Promise.all([getChannelVersion(owner, id), exportVersion(owner, id, format)]);
  const safeId = version.id.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  return new Response(content, { headers: {
    'Content-Type': format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="channel-${safeId}.${format}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  } });
}
