import 'server-only';

import { createHash } from 'node:crypto';
import type { Owner } from '@/features/auth/owner';
import type { AdaptationChannel } from '@/features/ai/contracts';
import { createClient } from '@/lib/supabase/server';
import type { ChannelVersion } from './types';

export class ChannelError extends Error {
  constructor(readonly code: string) { super(code); }
}

type VersionRow = { id: string; revision_id: string; locale: 'pt' | 'en'; channel: AdaptationChannel;
  body: string; hash: string; blog_url: string; created_at: string };
function mapVersion(row: VersionRow): ChannelVersion {
  return { id: row.id, revisionId: row.revision_id, locale: row.locale, channel: row.channel,
    body: row.body, hash: row.hash, blogUrl: row.blog_url, createdAt: row.created_at };
}
async function ownerClient(owner: Owner) {
  const client = await createClient();
  const { data } = await client.auth.getUser();
  if (data.user?.id !== owner.id) throw new ChannelError('UNAUTHORIZED');
  return client;
}

export async function requestAdaptation(owner: Owner, revisionId: string, channel: AdaptationChannel) {
  if (channel !== 'linkedin' && channel !== 'substack') throw new ChannelError('INVALID_CHANNEL');
  const client = await ownerClient(owner);
  const { data: head, error } = await client.from('channel_version_heads').select('version_id')
    .eq('revision_id', revisionId).eq('channel', channel).maybeSingle();
  if (error) throw new ChannelError('CHANNEL_READ_FAILED');
  const { enqueue } = await import('@/features/jobs/queue');
  return enqueue(owner, channel === 'linkedin' ? 'adaptation_linkedin' : 'adaptation_substack', revisionId,
    { expectedVersionId: head?.version_id ?? null });
}

export async function createChannelVersion(owner: Owner, input: Omit<ChannelVersion, 'id' | 'createdAt' | 'revisionId' | 'locale' | 'hash'> & {
  revisionId: string; previousVersionId?: string;
}): Promise<ChannelVersion> {
  const client = await ownerClient(owner);
  const hash = createHash('sha256').update(input.body).digest('hex');
  const { data, error } = await client.rpc('create_channel_version', { p_revision_id: input.revisionId,
    p_channel: input.channel, p_body: input.body, p_hash: hash, p_blog_url: input.blogUrl,
    p_previous_version_id: input.previousVersionId ?? null });
  if (error || typeof data !== 'string') throw new ChannelError(error?.message ?? 'CHANNEL_VERSION_FAILED');
  const { data: row, error: readError } = await client.from('channel_versions').select('*').eq('id', data).single();
  if (readError || !row) throw new ChannelError(readError?.message ?? 'CHANNEL_VERSION_FAILED');
  return mapVersion(row as VersionRow);
}

export async function getChannelVersion(owner: Owner, id: string): Promise<ChannelVersion> {
  const client = await ownerClient(owner);
  const { data, error } = await client.from('channel_versions').select('*').eq('id', id).single();
  if (error || !data) throw new ChannelError('NOT_FOUND');
  return mapVersion(data as VersionRow);
}

export async function listChannelVersions(owner: Owner, revisionId: string): Promise<ChannelVersion[]> {
  const client = await ownerClient(owner);
  const { data: heads, error: headError } = await client.from('channel_version_heads').select('version_id')
    .eq('revision_id', revisionId);
  if (headError) throw new ChannelError('CHANNEL_READ_FAILED');
  const ids = (heads ?? []).map((row) => row.version_id);
  if (!ids.length) return [];
  const { data, error } = await client.from('channel_versions').select('*').in('id', ids).order('created_at', { ascending: false });
  if (error) throw new ChannelError('CHANNEL_READ_FAILED');
  return (data ?? []).map((row) => mapVersion(row as VersionRow));
}

export async function recordManualPublication(owner: Owner, id: string, url: string): Promise<void> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new ChannelError('INVALID_URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new ChannelError('INVALID_URL');
  const client = await ownerClient(owner);
  const { error } = await client.rpc('record_manual_channel_publication', { p_version_id: id, p_url: parsed.href });
  if (error) throw new ChannelError(error.message);
}
