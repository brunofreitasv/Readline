import 'server-only';

import { isIP } from 'node:net';
import { z } from 'zod';
import { decryptSecret } from '../../../lib/crypto';
import { createAdminClient } from '../../../lib/supabase/admin';
import type { Owner } from '../../auth/owner';
import type { Job } from '../../jobs/types';
import type { ChannelVersion } from '../types';
import { readLinkedInOAuthConfig } from './oauth';

export const LINKEDIN_TEXT_LIMIT = 3000;
const apiVersionFormat = /^[0-9]{4}(0[1-9]|1[0-2])$/;
const memberFormat = /^urn:li:person:[A-Za-z0-9_-]{1,128}$/;
const postIdFormat = /^urn:li:(share|ugcPost):[0-9]+$/;
const uuid = z.uuid();
const jobStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'uncertain']);
const approvedJob = z.object({
  id: uuid, owner_id: uuid, revision_id: uuid, kind: z.literal('linkedin_publish'), status: jobStatus,
  payload: z.record(z.string(), z.unknown()), checkpoint: z.record(z.string(), z.unknown()),
  attempts: z.number(), lease_token: uuid.nullable(), error_code: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
});
const sendIntent = z.object({
  owner_id: uuid, member_urn: z.string().regex(memberFormat), commentary: z.string(),
  api_version: z.string().regex(apiVersionFormat), encrypted_token: z.string(),
});
const preflightFailure = z.object({ error: z.string() });

function siteOrigin(): string | null {
  const url = URL.parse(process.env.SITE_URL ?? '');
  if (url?.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') ||
    isIP(url.hostname) || /\.(localhost|local)$/.test(url.hostname) || url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin;
}

export function isLinkedInPublishingConfigured(): boolean {
  return Boolean(siteOrigin() && readLinkedInOAuthConfig() && apiVersionFormat.test(process.env.LINKEDIN_API_VERSION?.trim() ?? ''));
}

export function linkedInPreview(version: Pick<ChannelVersion, 'body' | 'blogUrl'>): string {
  const body = version.body.replace(/[ \t\n\r\f\v]+$/, '');
  return body === version.blogUrl || body.endsWith(`\n${version.blogUrl}`) ? body : `${body}\n\n${version.blogUrl}`;
}

export async function approveLinkedIn(owner: Owner, versionId: string, expectedHash: string, expectedMember?: string): Promise<Job> {
  if (!isLinkedInPublishingConfigured()) throw new Error('NOT_CONFIGURED');
  if (!uuid.safeParse(versionId).success || typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHash) ||
    (expectedMember && !memberFormat.test(expectedMember))) throw new Error('STALE');
  const { data, error } = await createAdminClient().rpc('approve_linkedin', {
    p_owner_id: owner.id, p_version_id: versionId, p_expected_hash: expectedHash, p_expected_member: expectedMember ?? null,
    p_site_origin: siteOrigin(), p_api_version: process.env.LINKEDIN_API_VERSION?.trim(),
  });
  if (error) throw new Error(error.message);
  const parsed = approvedJob.safeParse(data);
  if (!parsed.success) throw new Error('LINKEDIN_APPROVAL_FAILED');
  const row = parsed.data;
  return {
    id: row.id, ownerId: row.owner_id, revisionId: row.revision_id, kind: row.kind, status: row.status, payload: row.payload,
    checkpoint: row.checkpoint, attempts: row.attempts, leaseToken: row.lease_token, errorCode: row.error_code,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

type SendResult = { status: 'succeeded' | 'failed' | 'uncertain'; externalId: string | null };
type ClassifiedResult = SendResult & { errorCode: string | null };

function classifyResponse(response: Response): ClassifiedResult {
  const id = response.headers.get('x-restli-id');
  if (response.status === 201 && id && postIdFormat.test(id)) {
    return { status: 'succeeded', externalId: id, errorCode: null };
  }
  if ([400, 401, 403, 404, 405, 413, 415, 429].includes(response.status)) {
    return {
      status: 'failed', externalId: null, errorCode: response.status === 401 ? 'LINKEDIN_RECONNECT_REQUIRED' : 'LINKEDIN_REJECTED_POST',
    };
  }
  return { status: 'uncertain', externalId: null, errorCode: 'LINKEDIN_RESULT_UNKNOWN' };
}

async function post(intent: z.infer<typeof sendIntent>, key: Buffer): Promise<ClassifiedResult> {
  let token: string;
  try {
    token = decryptSecret(intent.encrypted_token, key, `${intent.owner_id}:${intent.member_urn}`);
  } catch {
    return { status: 'failed', externalId: null, errorCode: 'LINKEDIN_RECONNECT_REQUIRED' };
  }
  if (intent.commentary.length > LINKEDIN_TEXT_LIMIT) {
    return { status: 'failed', externalId: null, errorCode: 'LINKEDIN_TEXT_TOO_LONG' };
  }
  const commentary = intent.commentary.replace(/[|{}@\[\]()<>#\\*_~]/g, '\\$&');
  try {
    const response = await fetch('https://api.linkedin.com/rest/posts', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`, 'LinkedIn-Version': intent.api_version,
        'X-Restli-Protocol-Version': '2.0.0', 'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        author: intent.member_urn, commentary, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        isReshareDisabledByAuthor: false,
      }),
    });
    void response.body?.cancel().catch(() => undefined);
    return classifyResponse(response);
  } catch {
    return { status: 'uncertain', externalId: null, errorCode: 'LINKEDIN_RESULT_UNKNOWN' };
  }
}

export async function sendLinkedIn(jobId: string, leaseToken: string): Promise<SendResult> {
  const client = createAdminClient();
  const key = readLinkedInOAuthConfig()?.key;
  const { data, error } = await client.rpc('begin_linkedin_send', {
    p_job_id: jobId, p_lease_token: leaseToken, p_site_origin: key ? siteOrigin() : null,
  });
  if (error) throw new Error(error.message);
  if (preflightFailure.safeParse(data).success) return { status: 'failed', externalId: null };
  const intent = sendIntent.safeParse(data);
  if (!intent.success || !key) throw new Error('LINKEDIN_INVALID_SEND_INTENT');
  const { status, externalId, errorCode } = await post(intent.data, key);
  const finish = await client.rpc('finish_linkedin_send', {
    p_job_id: jobId, p_lease_token: leaseToken, p_status: status, p_external_id: externalId, p_error_code: errorCode,
  });
  if (finish.error) throw new Error(finish.error.message);
  return { status, externalId };
}

const publicationRow = z.object({
  job_id: uuid, external_id: z.string().regex(postIdFormat).nullable(), manual_post_url: z.string().nullable(),
  jobs: z.object({ status: jobStatus, error_code: z.string().nullable() }),
});

export async function getLinkedInPublication(owner: Owner, version: Pick<ChannelVersion, 'id' | 'revisionId' | 'locale'>, memberUrn: string | null) {
  const client = createAdminClient();
  const { data: revision, error } = await client.from('article_revisions').select('article_id').eq('id', version.revisionId).single();
  if (error || !revision) throw new Error('LINKEDIN_PUBLICATION_READ_FAILED');
  const select = () => {
    const query = client.from('linkedin_publications')
      .select('job_id,external_id,manual_post_url,jobs!inner(status,error_code,article_revisions!inner(article_id))').eq('owner_id', owner.id);
    return memberUrn ? query.eq('member_urn', memberUrn) : query;
  };
  const [current, unresolved] = await Promise.all([
    select().eq('version_id', version.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    select().eq('locale', version.locale).eq('jobs.article_revisions.article_id', revision.article_id)
      .eq('jobs.status', 'uncertain').is('manual_post_url', null)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (current.error || unresolved.error) throw new Error('LINKEDIN_PUBLICATION_READ_FAILED');
  return { current: publicationRow.nullable().parse(current.data), unresolved: publicationRow.nullable().parse(unresolved.data) };
}

const pendingPublication = z.object({ job_id: uuid, blog_url: z.url({ protocol: /^https$/ }), member_urn: z.string().regex(memberFormat) });

export async function getUnresolvedLinkedInPublications(owner: Owner) {
  const { data, error } = await createAdminClient().from('linkedin_publications')
    .select('job_id,blog_url,member_urn,jobs!inner(status)').eq('owner_id', owner.id)
    .eq('jobs.status', 'uncertain').is('manual_post_url', null).order('created_at', { ascending: false });
  if (error) throw new Error('LINKEDIN_PUBLICATION_READ_FAILED');
  return pendingPublication.array().parse(data);
}

export async function confirmLinkedInManually(owner: Owner, jobId: string, url: string): Promise<void> {
  const parsed = URL.parse(url.trim());
  if (!uuid.safeParse(jobId).success || !parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
    !['www.linkedin.com', 'linkedin.com'].includes(parsed.hostname) || !/^\/(feed\/update|posts)\/.+/.test(parsed.pathname)) {
    throw new Error('INVALID_LINKEDIN_URL');
  }
  const { error } = await createAdminClient().rpc('confirm_linkedin_manually', {
    p_owner_id: owner.id, p_job_id: jobId, p_post_url: parsed.origin + parsed.pathname,
  });
  if (error) throw new Error(error.message);
}
