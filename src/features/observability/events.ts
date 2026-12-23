import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { ReviewValidationReason } from '@/features/ai/gemini';

const stages = {
  worker: ['cycle'],
  review: ['review.load_revision', 'review.prior_claims', 'review.persist', 'review.reserve_budget',
    'review.settle_budget', 'review.gemini', 'review.tavily', 'review.validate'],
  publication: ['publication.validate', 'publication.release', 'publication.enqueue'],
  distribution: ['distribution.preview', 'distribution.health', 'distribution.pre_arm',
    'distribution.buffer', 'distribution.reconcile'],
} as const;
const codes = [
  'OK', 'WORKER_PROCESSED', 'REVIEW_QUEUE_FAILED', 'OUTBOX_QUEUE_FAILED', 'ARTICLE_REMOVAL_QUEUE_FAILED', 'WORKER_QUEUES_FAILED',
  'STALE_INTENT', 'CHANNEL_INVALID', 'LEASE_LOST', 'PREVIEW_CHANGED', 'APPROVAL_REQUIRED',
  'HEALTH_STALE', 'PROVIDER_BLOCKED', 'ATTEMPTS_EXHAUSTED', 'TELEMETRY_WRITE_FAILED',
  'REVISION_READ_FAILED', 'NOT_FOUND', 'CONTINUITY_READ_FAILED', 'STALE_REVISION', 'STALE_LEASE',
  'WORKER_STEP_FAILED', 'BUDGET_EXCEEDED', 'BUDGET_RESERVE_FAILED', 'BUDGET_SETTLE_FAILED',
  'AI_DISABLED', 'INVALID_REVIEW_OPTIONS', 'REVIEW_SEARCH_DISABLED', 'INPUT_TOO_LARGE',
  'INVALID_REVIEW_CHECKPOINT', 'AI_REVIEW_OUTPUT_INVALID', 'PROVIDER_RATE_LIMITED',
  'PROVIDER_TIMEOUT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_REJECTED', 'SEARCH_FAILED',
  'PREVIEW_FAILED', 'AI_UNAVAILABLE', 'INVALID_PREVIEW', 'BUFFER_REJECTED',
  'BUFFER_UNKNOWN_EFFECT', 'BUFFER_DRAFT_ACCEPTED', 'BUFFER_PUBLISHED', 'BUFFER_SCHEDULED',
  'BUFFER_ACCEPTED', 'PROVIDER_POST_ERROR', 'BUFFER_POLL_RETRY', 'BUFFER_WORKER_FAILED', 'PUBLICATION_FAILED', 'REVIEW_STALE', 'UNAUTHORIZED',
  'PREVIEW_READY', 'PUBLICATION_STALE', 'STALE', 'FINDINGS_UNACKNOWLEDGED', 'REVIEW_ACTIVE',
  'ORIGINAL_ONLY', 'PUBLICATION_SOURCE_CONFLICT', 'INVALID_LOCALE',
] as const;
const previewValidationReasons = ['invalid_json', 'invalid_shape', 'channel_mismatch', 'duplicate_copy',
  'copy_field_invalid', 'canonical_url_invalid', 'prohibited_copy', 'hook_too_long', 'copy_too_long', 'unknown'] as const;
export type PreviewValidationReason = (typeof previewValidationReasons)[number];

const outcomes = ['ok', 'failed', 'retry', 'blocked'] as const;

export type DiagnosticWorkflow = keyof typeof stages;
export type DiagnosticStage = (typeof stages)[DiagnosticWorkflow][number];
export type DiagnosticOutcome = (typeof outcomes)[number];
export type DiagnosticCode = (typeof codes)[number];

export type DiagnosticEvent = {
  runId: string;
  diagnosticId: string;
  workflow: DiagnosticWorkflow;
  stage: DiagnosticStage;
  outcome: DiagnosticOutcome;
  code: DiagnosticCode;
  durationMs?: number;
  attempt?: number;
  nextRetryAt?: string;
  httpStatus?: number;
  previewValidation?: PreviewValidationReason;
  reviewValidation?: ReviewValidationReason;
  jobId?: string;
  revisionId?: string;
  eventId?: string;
  destinationId?: string;
};

const execution = new AsyncLocalStorage<string>();

export function withDiagnosticRun<T>(work: () => T): T {
  return execution.run(randomUUID(), work);
}

export function getDiagnosticRunId(): string | undefined {
  return execution.getStore();
}

export function createDiagnosticIds(runId = getDiagnosticRunId()) {
  return { runId: uuid(runId) ? runId : randomUUID(), diagnosticId: randomUUID() };
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function boundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function utcDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/** Validate and project allowed scalars before sending to a log or diagnostic store. */
export function sanitizeDiagnosticEvent(event: DiagnosticEvent): DiagnosticEvent | null {
  const { runId, diagnosticId, workflow, stage, outcome, code,
    durationMs, attempt, nextRetryAt, httpStatus, jobId, revisionId, eventId, destinationId, previewValidation, reviewValidation } = event;
  if (!uuid(runId) || !uuid(diagnosticId)
    || typeof workflow !== 'string' || !Object.hasOwn(stages, workflow) || !(stages[workflow] as readonly string[]).includes(stage)
    || !outcomes.includes(outcome) || !codes.includes(code)) return null;

  const safe: DiagnosticEvent = { runId, diagnosticId, workflow, stage, outcome, code };
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
    const rounded = Math.round(durationMs);
    if (Number.isSafeInteger(rounded)) safe.durationMs = rounded;
  }
  if (boundedInteger(attempt, 1, 2_147_483_647)) safe.attempt = attempt;
  if (utcDate(nextRetryAt)) safe.nextRetryAt = nextRetryAt;
  if (boundedInteger(httpStatus, 100, 599)) safe.httpStatus = httpStatus;
  if (stage === 'distribution.preview' && code === 'INVALID_PREVIEW' && previewValidation
    && previewValidationReasons.includes(previewValidation)) safe.previewValidation = previewValidation;
  if (stage === 'review.gemini' && code === 'AI_REVIEW_OUTPUT_INVALID'
    && (reviewValidation === 'empty' || reviewValidation === 'invalid_json' || reviewValidation === 'invalid_shape')) {
    safe.reviewValidation = reviewValidation;
  }
  if (uuid(jobId)) safe.jobId = jobId;
  if (uuid(revisionId)) safe.revisionId = revisionId;
  if (uuid(eventId)) safe.eventId = eventId;
  if (uuid(destinationId)) safe.destinationId = destinationId;
  return safe;
}
