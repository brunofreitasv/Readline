import 'server-only';

import { createDiagnosticIds, type DiagnosticCode, type DiagnosticStage } from '@/features/observability/events';
import { reportDiagnostic, withDiagnosticReports } from '@/features/observability/report';
import { isPriorWarning, withoutSupersededFindings, type PriorFinding } from '@/features/ai/review-continuity';
import { isCurrentReviewFinding, resolveReviewAttempts, type PhaseRefs, type PhaseResults } from '@/features/ai/review-attempts';
import { loadReviewCoverage, type ReviewCoverage } from '@/features/ai/review-coverage';
import { publicationRequirementsSchema, type PublicationRequirements } from './requirements';
import type { Locale, Revision } from '@/features/articles/types';
import { latestJob } from '@/features/jobs/queue';
import { jobStatusLabels, type JobStatus } from '@/features/jobs/types';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { renderMarkdown } from '@/lib/markdown';
import { readPublicationEffects } from '@/features/distribution/repository';
import { readBufferConfig } from '@/features/distribution/config';
import { publicationEffectsSchema, type PublicationEffects } from './publication-effects';

const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PublicationReviewToken = { id: string; status: JobStatus } | null;

export type PublicationPreview = Pick<Revision, 'id' | 'articleId' | 'locale' | 'title' | 'slug' | 'body' | 'tags' | 'hash' | 'sourceRevisionId'> & {
  review: PublicationReviewToken;
  phases?: PhaseRefs;
  results?: PhaseResults;
  lifecycleToken: string;
  requirements: PublicationRequirements;
  effects: PublicationEffects;
  renderedBody: string;
  coverage: ReviewCoverage;
  findings: Array<{ id: string; quote: string; phase: 'editorial' | 'factual' | null; outcome?: 'supported' | 'challenged' | 'mixed' | 'insufficient' | 'suggestion' | null; sourceRevisionId?: string; contextChanged?: boolean }>;
  publishedRevisionId: string | null;
  publishedSlug: string | null;
  wasPublished: boolean;
  hasHistoricalPublication?: boolean;
  publicationSourceConflict?: boolean;
};

export class PublicationError extends Error {
  constructor(readonly code: string) { super(code); }
}

function raise(error: { message?: string; code?: string }): never {
  const message = error.message ?? '';
  const code = ['EFFECTS_STALE', 'REVIEW_STALE', 'REVIEW_ACTIVE', 'PUBLICATION_STALE', 'STALE', 'UNAUTHORIZED', 'FINDINGS_UNACKNOWLEDGED', 'ORIGINAL_ONLY', 'NOT_FOUND', 'INVALID_LOCALE', 'PUBLICATION_SOURCE_CONFLICT'].find((value) => message.includes(value))
    ?? (error.code === '42501' ? 'UNAUTHORIZED' : 'PUBLICATION_FAILED');
  throw new PublicationError(code);
}

export async function getPublicationPreview(owner: Owner, revisionId: string): Promise<PublicationPreview> {
  const supabase = await createClient();
  const { data: revision, error: revisionError } = await supabase.from('article_revisions')
    .select('id,article_id,locale,title,slug,body,tags,hash,source_revision_id')
    .eq('id', revisionId).single();
  if (revisionError || !revision) raise(revisionError ?? { message: 'NOT_FOUND' });
  const { data: article, error: articleError } = await supabase.from('articles')
    .select('owner_id,deleted_at,source_locale').eq('id', revision.article_id).single();
  if (articleError || !article || article.owner_id !== owner.id || article.deleted_at) raise(articleError ?? { message: 'NOT_FOUND' });
  if (revision.locale !== article.source_locale || revision.source_revision_id !== null) raise({ message: 'ORIGINAL_ONLY' });
  const { data: head, error: headError } = await supabase.from('article_heads')
    .select('revision_id').eq('article_id', revision.article_id).eq('locale', revision.locale).single();
  if (headError || head?.revision_id !== revision.id) raise({ message: 'STALE' });
  const reviewJob = await latestJob(owner, 'review', revision.id);
  const attempts = await resolveReviewAttempts(reviewJob, async () =>
    supabase.rpc('owner_review_attempts', { p_revision_id: revision.id }));
  const sources = [...new Set(Object.values(attempts.results).filter((id): id is string => Boolean(id)))];
  const current = await Promise.all(sources.map(async jobId => {
    const { data, error } = await supabase.from('review_findings')
      .select('id,quote,phase,outcome').eq('revision_id', revision.id).eq('job_id', jobId);
    if (error) raise(error);
    return (data ?? []) as PublicationPreview['findings'];
  }));
  const currentFindings = current.flatMap((rows, index) => rows.filter(row =>
    isCurrentReviewFinding({ ...row, phase: row.phase ?? null, jobId: sources[index] }, attempts.results)));
  const coverage = await loadReviewCoverage(supabase, revision.id);
  const { data: inherited, error: inheritedError } = await supabase.rpc('owner_review_continuity', { p_revision_id: revision.id });
  if (inheritedError || !Array.isArray(inherited)) raise(inheritedError ?? { message: 'PUBLICATION_FAILED' });
  const continuity = inherited as PriorFinding[];
  const findings = [...withoutSupersededFindings(currentFindings, continuity),
    ...continuity.filter(isPriorWarning).map(({ id, quote, phase, outcome, sourceRevisionId, contextChanged }) =>
      ({ id, quote, phase, outcome, sourceRevisionId, contextChanged }))];
  const { data: lifecycle, error: lifecycleError } = await supabase.rpc('owner_publication_lifecycle', { p_article_id: revision.article_id });
  if (lifecycleError) raise(lifecycleError);
  if (typeof lifecycle?.lifecycleToken !== 'string' || !SHA256.test(lifecycle.lifecycleToken)
    || !(lifecycle.publishedRevisionId === null || (typeof lifecycle.publishedRevisionId === 'string' && UUID.test(lifecycle.publishedRevisionId)))
    || !(lifecycle.publishedSlug === null || typeof lifecycle.publishedSlug === 'string')
    || typeof lifecycle.wasPublished !== 'boolean' || typeof lifecycle.hasHistoricalPublication !== 'boolean'
    || typeof lifecycle.publicationSourceConflict !== 'boolean') throw new PublicationError('PUBLICATION_FAILED');
  const { data: required, error: requirementsError } = await supabase.rpc('owner_publication_requirements', { p_revision_id: revision.id });
  if (requirementsError) raise(requirementsError);
  const requirements = publicationRequirementsSchema.safeParse(required);
  const visibleIds = new Set(findings.map(finding => finding.id));
  if (!requirements.success || !requirements.data.ids.every(id => visibleIds.has(id))) {
    throw new PublicationError('PUBLICATION_FAILED');
  }
  const { data: distribution, error: effectsError } = await readPublicationEffects(owner, revision.article_id);
  if (effectsError) raise(effectsError);
  const effects = publicationEffectsSchema.safeParse(distribution);
  if (!effects.success) throw new PublicationError('PUBLICATION_FAILED');
  const renderedBody = await renderMarkdown(revision.body);
  return {
    id: revision.id,
    effects: effects.data,
    renderedBody,
    requirements: requirements.data,
    coverage,
    articleId: revision.article_id,
    locale: revision.locale as Locale,
    title: revision.title,
    slug: revision.slug,
    body: revision.body,
    tags: revision.tags,
    hash: revision.hash,
    sourceRevisionId: revision.source_revision_id,
    review: reviewJob ? { id: reviewJob.id, status: reviewJob.status } : null,
    findings,
    phases: attempts.phases,
    results: attempts.results,
    lifecycleToken: lifecycle.lifecycleToken,
    publishedRevisionId: lifecycle.publishedRevisionId,
    publishedSlug: lifecycle.publishedSlug,
    wasPublished: lifecycle.wasPublished,
    hasHistoricalPublication: lifecycle.hasHistoricalPublication,
    publicationSourceConflict: lifecycle.publicationSourceConflict,
  };
}

export function approveAndPublish(
  owner: Owner,
  revisionId: string,
  expectedHash: string,
  acknowledgedFindingIds: string[],
  review: PublicationReviewToken,
  lifecycleToken: string,
  acknowledgedGap: boolean,
  requirementsToken: string,
  effectsToken: string,
): Promise<{ publicationId: string }> {
  return withDiagnosticReports(() => releasePublication(owner, revisionId, expectedHash, acknowledgedFindingIds, review, lifecycleToken, acknowledgedGap, requirementsToken, effectsToken));
}

async function verifyRevisionOwner(
  supabase: Awaited<ReturnType<typeof createClient>>, owner: Owner, revisionId: string,
): Promise<boolean> {
  if (!UUID.test(revisionId)) return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => { resolve(false); controller.abort(); }, 350);
      }),
      (async () => {
        const { data, error } = await supabase.from('article_revisions')
          .select('id,articles!inner(owner_id,deleted_at)').eq('id', revisionId)
          .eq('articles.owner_id', owner.id).is('articles.deleted_at', null)
          .abortSignal(controller.signal).maybeSingle();
        return !error && data?.id === revisionId;
      })(),
    ]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function releasePublication(
  owner: Owner,
  revisionId: string,
  expectedHash: string,
  acknowledgedFindingIds: string[],
  review: PublicationReviewToken,
  lifecycleToken: string,
  acknowledgedGap: boolean,
  requirementsToken: string,
  effectsToken: string,
): Promise<{ publicationId: string }> {
  const started = performance.now();
  const { runId } = createDiagnosticIds();
  const codeFor = (error: unknown): DiagnosticCode => {
    switch (error instanceof PublicationError ? error.code : '') {
      case 'STALE': case 'PUBLICATION_STALE': case 'REVIEW_STALE': case 'REVIEW_ACTIVE':
      case 'FINDINGS_UNACKNOWLEDGED': case 'UNAUTHORIZED': case 'ORIGINAL_ONLY': case 'NOT_FOUND':
      case 'INVALID_LOCALE': case 'PUBLICATION_SOURCE_CONFLICT':
        return (error as PublicationError).code as DiagnosticCode;
      default: return 'PUBLICATION_FAILED';
    }
  };
  const report = (stage: DiagnosticStage, code: DiagnosticCode, durationMs: number, linked = false) =>
    reportDiagnostic({ ...createDiagnosticIds(runId), workflow: 'publication', stage, outcome: code === 'OK' ? 'ok' : 'failed',
      code, revisionId: linked ? revisionId : undefined, durationMs });

  let ids: string[];
  let supabase: Awaited<ReturnType<typeof createClient>>;
  try {
    if (typeof lifecycleToken !== 'string' || !SHA256.test(lifecycleToken)) throw new PublicationError('PUBLICATION_STALE');
    if (typeof effectsToken !== 'string' || !SHA256.test(effectsToken)) throw new PublicationError('EFFECTS_STALE');
    if (typeof requirementsToken !== 'string' || !SHA256.test(requirementsToken)) throw new PublicationError('REVIEW_STALE');
    if (typeof acknowledgedGap !== 'boolean' || !Array.isArray(acknowledgedFindingIds)) {
      throw new PublicationError('FINDINGS_UNACKNOWLEDGED');
    }
    if (!SHA256.test(expectedHash)) throw new PublicationError('STALE');
    ids = [...new Set(acknowledgedFindingIds)];
    if (ids.length !== acknowledgedFindingIds.length || ids.some((id) => !UUID.test(id))) {
      throw new PublicationError('FINDINGS_UNACKNOWLEDGED');
    }
    if (review !== null && (!review || !UUID.test(review.id) || !Object.hasOwn(jobStatusLabels, review.status))) {
      throw new PublicationError('REVIEW_STALE');
    }
    supabase = await createClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user || userData.user.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  } catch (error) {
    report('publication.validate', codeFor(error), performance.now() - started);
    throw error;
  }
  const releaseStart = performance.now();
  const validationDuration = releaseStart - started;
  try {
    const { data: attestation, error: attestationError } = await createAdminClient().rpc('attest_publication_effects', {
      p_owner_id: owner.id,
      p_revision_id: revisionId,
      p_expected_effects_token: effectsToken,
      p_runtime_mode: readBufferConfig()?.mode ?? null,
    });
    if (attestationError) raise(attestationError);
    if (typeof attestation !== 'string' || !UUID.test(attestation)) throw new PublicationError('EFFECTS_STALE');
    const { data, error } = await supabase.rpc('approve_and_publish_review_v5', {
      p_revision_id: revisionId,
      p_expected_hash: expectedHash,
      p_acknowledged_finding_ids: ids,
      p_expected_review_job_id: review?.id ?? null,
      p_expected_review_status: review?.status ?? null,
      p_expected_lifecycle_token: lifecycleToken,
      p_acknowledged_gap: acknowledgedGap,
      p_expected_requirements_token: requirementsToken,
      p_expected_effects_token: effectsToken,
      p_effects_attestation: attestation,
    });
    if (error) raise(error);
    if (typeof data !== 'string') throw new PublicationError('PUBLICATION_FAILED');
    report('publication.validate', 'OK', validationDuration, true);
    report('publication.release', 'OK', performance.now() - releaseStart, true);
    // The current RPC confirms the release, not whether it was a no-op or
    // optional distribution was enqueued. Do not claim an enqueue here.
    return { publicationId: data };
  } catch (error) {
    const duration = performance.now() - releaseStart;
    const code = codeFor(error);
    const verified = code !== 'UNAUTHORIZED' && code !== 'NOT_FOUND' && await verifyRevisionOwner(supabase, owner, revisionId);
    report('publication.validate', 'OK', validationDuration, verified);
    report('publication.release', code, duration, verified);
    throw error;
  }
}

export async function unpublish(owner: Owner, articleId: string, locale: Locale): Promise<void> {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user || userData.user.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  const { error } = await supabase.rpc('unpublish_article', { p_article_id: articleId, p_locale: locale });
  if (error) raise(error);
}
