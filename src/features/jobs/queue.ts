import 'server-only';

import type { Owner } from '@/features/auth/owner';
import type { Finding } from '@/features/ai/contracts';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import type { ArticleJobKind, ArticleLeasedJob, ContentLeasedJob, Job, JobKind, LeasedJob } from './types';

type JobRow = {
  id: string;
  owner_id: string;
  revision_id: string | null;
  content_request_id?: string | null;
  publication_event_id?: string | null;
  kind: JobKind;
  status: Job['status'];
  review_scope?: Job['reviewScope'];
  review_finding_id?: string | null;
  review_generation?: number;
  payload: Job['payload'];
  checkpoint: Job['checkpoint'];
  attempts: number;
  lease_token: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
};

export function mapJob(row: JobRow): Job {
  const fields = {
    id: row.id, ownerId: row.owner_id, status: row.status,
    payload: row.payload, checkpoint: row.checkpoint, attempts: row.attempts, leaseToken: row.lease_token,
    errorCode: row.error_code, createdAt: row.created_at, updatedAt: row.updated_at,
  };
  if (row.kind === 'content_translation') {
    if (!row.content_request_id || row.revision_id !== null) throw new Error('INVALID_JOB_SUBJECT');
    return { ...fields, kind: row.kind, revisionId: null, contentRequestId: row.content_request_id };
  }
  if (!row.revision_id || row.content_request_id) throw new Error('INVALID_JOB_SUBJECT');
  if (row.kind === 'distribution_preview') {
    if (!row.publication_event_id) throw new Error('INVALID_JOB_SUBJECT');
    return { ...fields, kind: row.kind, revisionId: row.revision_id, contentRequestId: null, publicationEventId: row.publication_event_id };
  }
  if (row.publication_event_id) throw new Error('INVALID_JOB_SUBJECT');
  return { ...fields, kind: row.kind, revisionId: row.revision_id, contentRequestId: null,
    ...(row.kind === 'review' ? { reviewScope: row.review_scope ?? 'full', reviewGeneration: row.review_generation,
      ...(row.review_finding_id ? { reviewFindingId: row.review_finding_id } : {}) } : {}) };
}

async function ownerClient(owner: Owner) {
  const client = await createClient();
  const { data } = await client.auth.getUser();
  if (data.user?.id !== owner.id) throw new Error('UNAUTHORIZED');
  return client;
}

export async function enqueue(owner: Owner, kind: ArticleJobKind, revisionId: string, payload: Job['payload'] = {}): Promise<Job> {
  const client = await ownerClient(owner);
  const { data, error } = await client.rpc('enqueue_job', { p_kind: kind, p_revision_id: revisionId, p_payload: payload });
  if (error || !data) throw new Error(error?.message ?? 'QUEUE_FAILED');
  return mapJob(data);
}

export async function cancelJob(owner: Owner, id: string): Promise<void> {
  const client = await ownerClient(owner);
  const { error } = await client.rpc('cancel_job', { p_job_id: id });
  if (error) throw new Error(error.message);
}

export async function latestJob(owner: Owner, kind: ArticleJobKind, revisionId: string): Promise<Job | null> {
  const client = await createClient();
  const query = client.from('jobs').select('*').eq('owner_id', owner.id).eq('kind', kind).eq('revision_id', revisionId);
  const ordered = kind === 'review' ? query.order('review_generation', { ascending: false })
    : query.order('created_at', { ascending: false }).order('id', { ascending: false });
  const { data, error } = await ordered.limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapJob(data) : null;
}

export async function latestEditorialJob(owner: Owner, revisionId: string): Promise<Job | null> {
  const client = await ownerClient(owner);
  const { data, error } = await client.from('jobs').select('*').eq('owner_id', owner.id).eq('kind', 'review')
    .eq('revision_id', revisionId).in('review_scope', ['full', 'editorial']).order('review_generation', { ascending: false })
    .limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapJob(data) : null;
}

export async function claimJob(): Promise<ArticleLeasedJob | ContentLeasedJob | null> {
  const { data, error } = await createAdminClient().rpc('claim_job');
  if (error) throw new Error(error.message);
  if (!data) return null;
  const job = mapJob(data);
  if (job.status !== 'running' || !job.leaseToken || job.kind === 'distribution_preview') throw new Error('INVALID_LEASE');
  return { ...job, status: 'running', leaseToken: job.leaseToken };
}

export async function finishJobStep(job: LeasedJob, result: {
  status: 'queued' | 'succeeded' | 'failed' | 'uncertain';
  checkpoint?: Job['checkpoint'];
  errorCode?: string;
  retry?: boolean;
  findings?: Finding[];
}): Promise<void> {
  const { error } = await createAdminClient().rpc('finish_job_step', {
    p_job_id: job.id, p_lease_token: job.leaseToken, p_status: result.status,
    p_checkpoint: result.checkpoint ?? job.checkpoint, p_error_code: result.errorCode ?? null,
    p_retry: result.retry ?? false, p_findings: result.findings ?? [],
  });
  if (error) throw new Error(error.message);
}
