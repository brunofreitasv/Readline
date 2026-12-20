'use server';

import { z } from 'zod';
import { getWorkingArticle, mapRevision } from '@/features/articles/repository';
import { requireOwner } from '@/features/auth/owner';
import { latestEditorialJob } from '@/features/jobs/queue';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { createClient } from '@/lib/supabase/server';
import { planEditorialDraft, renderEditorialDraft } from './editorial-draft';
import { editorialDraftReceipt, type EditorialDraftReceipt } from './editorial-draft-receipt';

type Result = { ok: true; body: string; receipt: EditorialDraftReceipt; token: string | null; savedAt: string | null }
  | { ok: false; code: 'CONFLICT' | 'FAILED' };

export async function saveEditorialDraftAction(revisionId: string, jobId: string, change?: {
  token: string; hunkId: string | null;
}): Promise<Result> {
  const validChange = z.object({ token: z.uuid(), hunkId: z.string().min(1).max(400).nullable() });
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
    if (change) {
      const working = await getWorkingArticle(revision.articleId);
      const draft = editorialDraftReceipt.safeParse(working?.editorial_review);
      if (!working || working.token !== change.token || working.base_revision_id !== revisionId
        || !draft.success || draft.data.jobId !== jobId || draft.data.revisionId !== revisionId
        || working.body !== renderEditorialDraft(revision.body, draft.data.hunks, draft.data.revertedIds)) {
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
      body = renderEditorialDraft(revision.body, receipt.hunks, receipt.revertedIds);
    } else {
      const job = await latestEditorialJob(owner, revisionId);
      if (!job || job.id !== jobId || job.status !== 'succeeded' || job.reviewScope !== 'editorial'
        || job.payload?.autoEditorialDraft !== true || job.payload?.editorialDraftApplied === true
        || job.checkpoint?.editorialStatus !== 'completed') return { ok: false, code: 'CONFLICT' };
      const { data: findings, error } = await client.from('review_findings').select('id,quote,suggestion,phase,decision')
        .eq('revision_id', revisionId).eq('job_id', jobId).limit(11);
      if (error || !findings || findings.length > 10) return { ok: false, code: 'FAILED' };
      const edits = findings.flatMap(finding => finding.phase === 'editorial' && finding.decision === null
        && typeof finding.suggestion === 'string' ? [{ id: String(finding.id), quote: String(finding.quote), suggestion: finding.suggestion }] : []);
      const plan = planEditorialDraft(revision.body, edits);
      body = plan.body;
      receipt = { jobId, revisionId, hunks: plan.hunks, revertedIds: [], deferredCount: plan.deferredIds.length };
    }
    const { data, error } = await client.rpc('save_editorial_working_draft', {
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
