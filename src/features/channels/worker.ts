import 'server-only';

import { createHash } from 'node:crypto';
import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage } from '@/features/ai/budget';
import { GeminiProvider } from '@/features/ai/gemini';
import type { AdaptationChannel } from '@/features/ai/contracts';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { finishJobStep } from '@/features/jobs/queue';
import type { ArticleLeasedJob } from '@/features/jobs/types';

function isTransient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) return Number(error.status) === 429 || Number(error.status) >= 500;
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

export async function runAdaptationJob(job: ArticleLeasedJob, revision: Revision): Promise<void> {
  if (job.kind !== 'adaptation_linkedin' && job.kind !== 'adaptation_substack') {
    await finishJobStep(job, { status: 'failed', errorCode: 'INVALID_JOB_KIND' });
    return;
  }
  const config = readAiConfig();
  if (!config) {
    await finishJobStep(job, { status: 'failed', errorCode: 'AI_DISABLED' });
    return;
  }
  if (revision.id !== job.revisionId || revision.body.length > 100000) {
    await finishJobStep(job, { status: 'failed', errorCode: revision.id !== job.revisionId ? 'NOT_FOUND' : 'INPUT_TOO_LARGE' });
    return;
  }
  const { data: publication, error: publicationError } = await createAdminClient().from('publications')
    .select('revision_id,locale,slug,withdrawn_at').eq('revision_id', revision.id).eq('locale', revision.locale)
    .is('withdrawn_at', null).maybeSingle();
  if (publicationError || !publication) {
    await finishJobStep(job, { status: 'failed', errorCode: 'REQUIRES_PUBLIC_SOURCE' });
    return;
  }
  let site: URL;
  try { site = new URL(process.env.SITE_URL ?? ''); }
  catch {
    await finishJobStep(job, { status: 'failed', errorCode: 'SITE_URL_NOT_CONFIGURED' });
    return;
  }
  if (!['https:', 'http:'].includes(site.protocol) || site.username || site.password) {
    await finishJobStep(job, { status: 'failed', errorCode: 'SITE_URL_NOT_CONFIGURED' });
    return;
  }
  const blogUrl = new URL(revision.locale === 'pt' ? `/pt/artigos/${encodeURIComponent(publication.slug)}`
    : `/en/articles/${encodeURIComponent(publication.slug)}`, site).href;
  const channel: AdaptationChannel = job.kind === 'adaptation_linkedin' ? 'linkedin' : 'substack';
  const reservation = await reserveUsage(job.id, `${job.leaseToken}:adapt`,
    estimateUsage(config, JSON.stringify({ title: revision.title, body: revision.body, channel }), false), config);
  let output: { body: string; usage: import('@/features/ai/contracts').Usage };
  try {
    output = await new GeminiProvider(config.apiKey, config.model).adapt(revision, channel, blogUrl, AbortSignal.timeout(30_000));
  } catch (error) {
    await settleUsage(reservation, null);
    const retry = isTransient(error);
    await finishJobStep(job, { status: 'failed', retry, errorCode: retry ? 'AI_TEMPORARY' : 'AI_ADAPTATION_FAILED' });
    return;
  }
  await settleUsage(reservation, actualUsage(config, output.usage), output.usage);
  const hash = createHash('sha256').update(output.body).digest('hex');
  const { error } = await createAdminClient().rpc('worker_create_channel_version', {
    p_job_id: job.id, p_lease_token: job.leaseToken, p_body: output.body, p_hash: hash, p_blog_url: blogUrl,
  });
  if (error) throw new Error(error.message);
}
