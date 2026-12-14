import 'server-only';

import { z } from 'zod';
import type { Owner } from '@/features/auth/owner';
import { mapJob } from '@/features/jobs/queue';
import type { Job } from '@/features/jobs/types';
import { createClient } from '@/lib/supabase/server';
import { parseContentSource, type ContentSubject, type ContentTranslationRequest } from './content-contracts';
import type { PrepareStatus } from './direction';

const requestRow = z.object({
  id: z.string(), owner_id: z.string(), subject: z.enum(['resume', 'profile', 'identity']),
  source_locale: z.enum(['pt', 'en']), source_version: z.number().int().nonnegative(),
  expected_draft_revision: z.number().int().nonnegative(), source: z.unknown(),
  invalidated_at: z.string().nullable(), result: z.unknown(),
});

export function mapContentTranslationRequest<S extends ContentSubject>(row: unknown, subject: S): ContentTranslationRequest<S> {
  const parsed = requestRow.safeParse(row);
  if (!parsed.success || parsed.data.subject !== subject) throw new Error('TRANSLATION_INTEGRITY');
  const fields = parsed.data;
  return {
    id: fields.id, ownerId: fields.owner_id, subject, sourceLocale: fields.source_locale,
    sourceVersion: fields.source_version, expectedDraftRevision: fields.expected_draft_revision,
    invalidatedAt: fields.invalidated_at, source: parseContentSource(subject, fields.source),
    result: fields.result === null ? null : parseContentSource(subject, fields.result),
  };
}

export function readContentRequest(row: unknown): ContentTranslationRequest {
  const parsed = requestRow.safeParse(row);
  if (!parsed.success) throw new Error('TRANSLATION_INTEGRITY');
  return mapContentTranslationRequest(parsed.data, parsed.data.subject);
}

export type ContentPreparation<S extends ContentSubject = ContentSubject> = {
  request: ContentTranslationRequest<S>;
  job: Job | null;
  status: PrepareStatus;
};

export function contentPreparationStatus(request: ContentTranslationRequest, job: Job | null): PrepareStatus {
  if (request.invalidatedAt !== null) return 'stale';
  if (request.result !== null) return 'ready';
  if (!job) return 'missing';
  if (job.status === 'queued' || job.status === 'running') return job.status;
  return 'failed';
}

export async function getContentPreparation(owner: Owner, requestId: string): Promise<ContentPreparation> {
  const client = await createClient();
  const auth = await client.auth.getUser();
  if (auth.data.user?.id !== owner.id) throw new Error('UNAUTHORIZED');

  const { data, error } = await client.rpc('read_content_translation_preparation', { p_request_id: requestId });
  if (error) throw new Error('CONTENT_READ_FAILED');
  if (!data) throw new Error('NOT_FOUND');
  const request = readContentRequest(data.request);
  const job = data.job ? mapJob({ ...data.job, lease_token: null }) : null;
  return { request, job, status: contentPreparationStatus(request, job) };
}
