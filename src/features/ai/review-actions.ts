'use server';

import { requireOwner } from '@/features/auth/owner';
import { ArticleError, getArticleSourceLocale, getCurrentRevision, revisionHash, validateTargetRevision } from '@/features/articles/repository';
import { TranslationError } from '@/features/translations/integrity';
import type { Revision } from '@/features/articles/types';
import { getPublicationPreview } from '@/features/publishing/service';
import { cancelJob, enqueue, latestJob } from '@/features/jobs/queue';
import { createClient } from '@/lib/supabase/server';
import { readAiConfig } from './budget';
import type { Finding } from './contracts';
import { replaceFindingQuote } from './review';

export type ReviewFinding = Finding & { decision: 'accepted' | 'rejected' | null };

export async function loadReviewAction(revisionId: string) {
  const owner = await requireOwner();
  const client = await createClient();
  const [job, findings, preview] = await Promise.all([
    latestJob(owner, 'review', revisionId),
    client.from('review_findings').select('id,quote,category,status,explanation,suggestion,evidence,decision')
      .eq('revision_id', revisionId).order('created_at'),
    getPublicationPreview(owner, revisionId).catch(() => null),
  ]);
  if (findings.error) throw new Error('REVIEW_READ_FAILED');
  const calls = Array.isArray(job?.checkpoint.calls) ? job.checkpoint.calls : [];
  return {
    enabled: readAiConfig() !== null && Boolean(process.env.TAVILY_API_KEY?.trim()),
    job: job && { id: job.id, status: job.status, errorCode: job.errorCode, steps: calls.length },
    findings: (findings.data ?? []) as ReviewFinding[],
    preview,
  };
}

export async function requestReviewAction(revisionId: string) {
  const owner = await requireOwner();
  if (!readAiConfig()) return { ok: false as const, code: 'AI_DISABLED' };
  if (!process.env.TAVILY_API_KEY?.trim()) return { ok: false as const, code: 'SEARCH_NOT_CONFIGURED' };
  try {
    await enqueue(owner, 'review', revisionId);
    return { ok: true as const };
  } catch {
    return { ok: false as const, code: 'QUEUE_FAILED' };
  }
}

export async function cancelReviewAction(id: string) {
  const owner = await requireOwner();
  await cancelJob(owner, id);
}

export async function decideFindingAction(id: string, decision: 'accepted' | 'rejected') {
  const owner = await requireOwner();
  const client = await createClient();
  let newBody: string | undefined;
  let newHash: string | undefined;
  let current: Revision | null = null;
  if (decision === 'accepted') {
    const { data: finding } = await client.from('review_findings').select('revision_id,quote,suggestion,article_revisions!review_findings_revision_id_fkey(article_id,locale)')
      .eq('id', id).maybeSingle();
    const source = finding?.article_revisions as unknown as { article_id: string; locale: Revision['locale'] } | null;
    if (!finding?.suggestion || !source) return { ok: false as const, code: 'NOT_FOUND' };
    current = await getCurrentRevision(owner, source.article_id, source.locale);
    if (!current || current.id !== finding.revision_id) return { ok: false as const, code: 'STALE' };
    try {
      newBody = replaceFindingQuote(current.body, finding.quote, finding.suggestion);
    } catch {
      return { ok: false as const, code: 'AMBIGUOUS_QUOTE' };
    }
    if (newBody.length > 100000) return { ok: false as const, code: 'INPUT_TOO_LARGE' };
    const update = { ...current, body: newBody };
    try {
      // Also detect unlinked legacy targets; only the current original may edit
      // its own facts independently of the other locale.
      const sourceLocale = await getArticleSourceLocale(owner, current.articleId);
      if (current.locale !== sourceLocale) await validateTargetRevision(owner, update, sourceLocale);
    } catch (error) {
      if (error instanceof TranslationError && error.code === 'TRANSLATION_INTEGRITY') {
        return { ok: false as const, code: 'TRANSLATION_INTEGRITY' };
      }
      if (error instanceof ArticleError && error.code === 'INVALID_TRANSLATION_SOURCE') {
        return { ok: false as const, code: 'STALE' };
      }
      return { ok: false as const, code: 'DECISION_FAILED' };
    }
    newHash = revisionHash(update);
  }
  const { data, error } = await client.rpc('decide_review_finding', {
    p_finding_id: id, p_decision: decision, p_new_body: newBody ?? null, p_new_hash: newHash ?? null,
  });
  if (error) return { ok: false as const, code: ['CONFLICT', 'INVALID_TRANSLATION_SOURCE'].includes(error.message) ? 'STALE' : 'DECISION_FAILED' };
  if (current && data && newBody !== undefined && newHash) {
    const { data: saved } = await client.from('article_revisions').select('created_at').eq('id', data).single();
    if (!saved) return { ok: false as const, code: 'REVISION_RELOAD_FAILED' };
    return { ok: true as const, revision: { ...current, id: data as string, body: newBody, hash: newHash, createdAt: saved.created_at } };
  }
  return { ok: true as const, revision: null };
}
