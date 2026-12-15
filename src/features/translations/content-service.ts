import 'server-only';

import { z } from 'zod';
import { parseContentSource, type ContentSubject, type ContentTranslationRequest } from './content-contracts';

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
