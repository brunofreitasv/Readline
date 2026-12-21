'use server';

import { z } from 'zod';
import { getWorkingArticle, mapRevision, revisionHash } from '@/features/articles/repository';
import type { Revision } from '@/features/articles/types';
import { requireOwner } from '@/features/auth/owner';
import { latestEditorialJob } from '@/features/jobs/queue';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { createClient } from '@/lib/supabase/server';
import { planEditorialDraft, renderEditorialDraft } from './editorial-draft';
import { editorialDraftReceipt, type EditorialDraftReceipt } from './editorial-draft-receipt';

type Result = { ok: true; body: string; receipt: EditorialDraftReceipt; token: string | null; savedAt: string | null; checkpoint?: Revision }
  | { ok: false; code: 'CONFLICT' | 'FAILED' };

export async function saveEditorialDraftAction(revisionId: string, jobId: string, change?: {
  token: string | null; hunkId: string | null; checkpoint?: boolean;
}): Promise<Result> {
  const validChange = z.object({ token: z.uuid().nullable(), hunkId: z.string().min(1).max(400).nullable(), checkpoint: z.boolean().optional() });
  if (!(await isSameOriginRequest()) || !z.uuid().safeParse(revisionId).success || !z.uuid().safeParse(jobId).success
    || (change !== undefined && !validChange.safeParse(change).success)) return { ok: false, code: 'FAILED' };
  const owner = await requireOwner();
  try {
    const client = await createClient();
    const { data: row, error: readError } = await client.from('article_revisions').select('*').eq('id', revisionId).maybeSingle();
    if (readError || !row || row.source_revision_id !== null) return { ok: false, code: 'CONFLICT' };
    const revision = mapRevision(row);
    let body: string;
    let receipt: EditorialDraftReceipt;
    let withFacts = false;
    if (change) {
      const working = await getWorkingArticle(revision.articleId);
      if ((working?.token ?? null) !== change.token || (working && working.base_revision_id !== revisionId)) {
        return { ok: false, code: 'CONFLICT' };
      }
      let baseline = revision.body;
      let rawReceipt = working?.editorial_review;
      if (change.checkpoint) {
        const { data } = await client.rpc('owner_previous_review_results', { p_revision_id: revisionId });
        const checkpoint = editorialDraftReceipt.safeParse(data?.editorialDiff);
        if (!checkpoint.success || checkpoint.data.jobId !== jobId) return { ok: false, code: 'CONFLICT' };
        const { data: origin } = await client.from('article_revisions').select('*').eq('id', checkpoint.data.revisionId).maybeSingle();
        if (!origin || origin.article_id !== revision.articleId) return { ok: false, code: 'CONFLICT' };
        baseline = String(origin.body);
        if (!working) rawReceipt = checkpoint.data;
      }
      const draft = editorialDraftReceipt.safeParse(rawReceipt);
      if (!draft.success || draft.data.jobId !== jobId || (!change.checkpoint && draft.data.revisionId !== revisionId)
        || (working?.body ?? revision.body) !== renderEditorialDraft(baseline, draft.data.hunks, draft.data.revertedIds)) {
        return { ok: false, code: 'CONFLICT' };
      }
      const reverted = new Set(draft.data.revertedIds);
      if (change.hunkId === null) {
        for (const hunk of draft.data.hunks) reverted.add(hunk.id);
      } else {
        if (!draft.data.hunks.some(hunk => hunk.id === change.hunkId)) return { ok: false, code: 'FAILED' };
        if (reverted.has(change.hunkId)) reverted.delete(change.hunkId); else reverted.add(change.hunkId);
      }
      receipt = { ...draft.data, revertedIds: [...reverted] };
      body = renderEditorialDraft(baseline, receipt.hunks, receipt.revertedIds);
    } else {
      const job = await latestEditorialJob(owner, revisionId);
      if (!job || job.id !== jobId || job.status !== 'succeeded' || job.reviewScope !== 'editorial'
        || job.payload?.autoEditorialDraft !== true || job.payload?.editorialDraftApplied === true
        || job.checkpoint?.editorialStatus !== 'completed') return { ok: false, code: 'CONFLICT' };
      withFacts = typeof job.payload.factualAfterEditorial === 'object' && job.payload.factualAfterEditorial !== null;
      const { data: findings, error } = await client.from('review_findings').select('id,quote,suggestion,phase,decision')
        .eq('revision_id', revisionId).eq('job_id', jobId).limit(11);
      if (error || !findings || findings.length > 10) return { ok: false, code: 'FAILED' };
      const edits = findings.flatMap(finding => finding.phase === 'editorial' && finding.decision === null
        && typeof finding.suggestion === 'string' ? [{ id: String(finding.id), quote: String(finding.quote), suggestion: finding.suggestion }] : []);
      const plan = planEditorialDraft(revision.body, edits);
      body = plan.body;
      receipt = { jobId, revisionId, hunks: plan.hunks, revertedIds: [], deferredCount: plan.deferredIds.length };
    }
    if (withFacts) {
      const { data, error } = await client.rpc('finish_editorial_with_facts', {
        p_revision_id: revisionId, p_job_id: jobId, p_body: body, p_hash: revisionHash({ ...revision, body }), p_review: receipt,
      });
      if (error) return { ok: false, code: error.code === '40001' ? 'CONFLICT' : 'FAILED' };
      const checkpointId = z.object({ revisionId: z.uuid() }).safeParse(data);
      if (!checkpointId.success) return { ok: false, code: 'FAILED' };
      const { data: checkpoint } = await client.from('article_revisions').select('*').eq('id', checkpointId.data.revisionId).maybeSingle();
      if (!checkpoint) return { ok: false, code: 'FAILED' };
      return { ok: true, body, receipt, token: null, savedAt: null, checkpoint: mapRevision(checkpoint) };
    }
    const { data, error } = await client.rpc(change?.checkpoint ? 'save_checkpoint_editorial_undo' : 'save_editorial_working_draft', {
      p_revision_id: revisionId, p_job_id: jobId, p_expected_token: change?.token ?? null,
      p_body: body, p_review: receipt,
    });
    if (error || !data) return { ok: false, code: error?.code === '40001' || error?.message === 'CONFLICT' ? 'CONFLICT' : 'FAILED' };
    const saved = z.object({ token: z.uuid().nullable(), savedAt: z.string().nullable() }).safeParse(data);
    return saved.success ? { ok: true, body, receipt, ...saved.data } : { ok: false, code: 'FAILED' };
  } catch {
    return { ok: false, code: 'FAILED' };
  }
}
