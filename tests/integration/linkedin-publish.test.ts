import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendLinkedIn } from '../../src/features/channels/linkedin/publish';
import { encryptSecret } from '../../src/lib/crypto';
import { integrationClient, integrationOrigin, removeArticleFixture, requiredIntegrationEnv, requireIdleIntegrationQueue } from './fixtures';

const root = 'https://blog.example.test';
const versionNumber = '202609';
const key = Buffer.alloc(32, 35);
const memberUrn = `urn:li:person:fixture-${randomUUID()}`;
const hash = 'a'.repeat(64);
const localFetch = globalThis.fetch.bind(globalThis);

describe('LinkedIn posting (local Supabase with fake LinkedIn)', () => {
  let admin: ReturnType<typeof integrationClient>;
  let ownerId: string;
  let apiOrigin: string;
  let articleId: string | undefined;
  let connectionCreated = false;
  let revisionId: string;
  let versionId: string;
  let blogUrl: string;

  beforeAll(async () => {
    apiOrigin = integrationOrigin();
    admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    ownerId = requiredIntegrationEnv('TEST_OWNER_USER_ID');
    const { data, error } = await admin.from('owners').select('user_id').eq('user_id', ownerId).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Provision TEST_OWNER_USER_ID as the local test owner');
  });

  beforeEach(async () => {
    interceptPost(() => { throw new Error('Unexpected LinkedIn request'); });
    await requireIdleIntegrationQueue(admin);
    vi.stubEnv('SITE_URL', root);
    vi.stubEnv('LINKEDIN_CLIENT_ID', 'fake-client-id');
    vi.stubEnv('LINKEDIN_CLIENT_SECRET', 'fake-client-secret');
    vi.stubEnv('LINKEDIN_TOKEN_KEY', key.toString('base64'));
    vi.stubEnv('LINKEDIN_API_VERSION', versionNumber);
    const slug = `linkedin-${randomUUID()}`;
    blogUrl = `${root}/pt/artigos/${slug}`;
    const article = await admin.from('articles').insert({ owner_id: ownerId }).select('id').single();
    if (article.error) throw article.error;
    articleId = article.data.id;
    const revision = await admin.from('article_revisions').insert({
      article_id: articleId, locale: 'pt', title: 'Publicado', slug, body: 'Artigo em português.', hash,
    }).select('id').single();
    if (revision.error) throw revision.error;
    revisionId = revision.data.id;
    const publication = await admin.from('publications').insert({
      article_id: articleId, revision_id: revisionId, locale: 'pt', title: 'Publicado', slug, body: 'Artigo em português.', hash,
    });
    if (publication.error) throw publication.error;
    versionId = await addVersion('Resumo aprovado.', null);
    const connection = await admin.from('linkedin_connections').insert({
      owner_id: ownerId, member_urn: memberUrn,
      encrypted_token: encryptSecret('fake-post-token', key, `${ownerId}:${memberUrn}`),
      expires_at: new Date(Date.now() + 600_000).toISOString(), scopes: ['w_member_social'],
    });
    if (connection.error) throw connection.error;
    connectionCreated = true;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    const cleanup = [];
    if (articleId) cleanup.push(removeArticleFixture(admin, articleId));
    if (connectionCreated) cleanup.push((async () => {
      const { error } = await admin.from('linkedin_connections').delete().eq('owner_id', ownerId).eq('member_urn', memberUrn);
      if (error) throw error;
    })());
    articleId = undefined;
    connectionCreated = false;
    await Promise.all(cleanup);
  });

  async function addVersion(body: string, previousVersionId: string | null) {
    const result = await admin.from('channel_versions').insert({
      revision_id: revisionId, locale: 'pt', channel: 'linkedin', body, hash: previousVersionId ? 'b'.repeat(64) : hash,
      blog_url: blogUrl, previous_version_id: previousVersionId,
    }).select('id').single();
    if (result.error) throw result.error;
    const head = await admin.from('channel_version_heads').upsert({ revision_id: revisionId, channel: 'linkedin', version_id: result.data.id });
    if (head.error) throw head.error;
    return result.data.id as string;
  }

  function approve() {
    return admin.rpc('approve_linkedin', {
      p_owner_id: ownerId, p_version_id: versionId, p_expected_hash: hash, p_expected_member: memberUrn,
      p_site_origin: root, p_api_version: versionNumber,
    });
  }

  async function lease() {
    const approval = await approve();
    if (approval.error) throw approval.error;
    const leaseToken = randomUUID();
    const claimed = await admin.from('jobs').update({
      status: 'running', attempts: 1, lease_token: leaseToken, lease_until: new Date(Date.now() + 90_000).toISOString(),
    }).eq('id', approval.data.id);
    if (claimed.error) throw claimed.error;
    return { jobId: approval.data.id as string, leaseToken };
  }

  function interceptPost(post: (init: RequestInit | undefined) => Response | Promise<Response>) {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === 'https://api.linkedin.com/rest/posts') return post(init);
      if (url.origin === apiOrigin) return localFetch(input, { ...init, redirect: 'error' });
      throw new Error('Unexpected network request in the LinkedIn integration fixture');
    });
  }

  function fakePost(response: () => Response | Promise<Response>) {
    const post = vi.fn(async (init: RequestInit | undefined) => {
      const payload = JSON.parse(init?.body as string);
      expect(payload.commentary).toBe(`Resumo aprovado.\n\n${blogUrl}`);
      expect(payload.author).toBe(memberUrn);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fake-post-token');
      return response();
    });
    interceptPost(post);
    return post;
  }

  it('one_send_for_double_click', async () => {
    const [first, second] = await Promise.all([approve(), approve()]);
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(first.data.id).toBe(second.data.id);
    const { jobId, leaseToken } = await lease();
    const post = fakePost(() => new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:12345' } }));
    const results = await Promise.allSettled([sendLinkedIn(jobId, leaseToken), sendLinkedIn(jobId, leaseToken)]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(results).toContainEqual({ status: 'fulfilled', value: { status: 'succeeded', externalId: 'urn:li:share:12345' } });
  });

  it('changed_version_invalidates_approval', async () => {
    const { jobId, leaseToken } = await lease();
    await addVersion('Editado.', versionId);
    const post = fakePost(() => new Response(null, { status: 500 }));
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'failed', externalId: null });
    expect(post).not.toHaveBeenCalled();
    const job = await admin.from('jobs').select('error_code').eq('id', jobId).single();
    expect(job.data).toEqual({ error_code: 'STALE' });
  });

  it('timeout_after_send_is_uncertain', async () => {
    const { jobId, leaseToken } = await lease();
    const post = fakePost(async () => { throw new DOMException('Request timed out', 'TimeoutError'); });
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'uncertain', externalId: null });
    expect(post).toHaveBeenCalledTimes(1);
    expect((await approve()).data).toMatchObject({ id: jobId, status: 'uncertain' });
  });

  it('guards uncertain and confirmed commentary even after publishing a new article revision', async () => {
    const { jobId, leaseToken } = await lease();
    fakePost(async () => { throw new DOMException('Request timed out', 'TimeoutError'); });
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toMatchObject({ status: 'uncertain' });
    const slug = blogUrl.split('/').at(-1);
    const revision = await admin.from('article_revisions').insert({
      article_id: articleId, locale: 'pt', title: 'Publicado', slug, body: 'Novo texto em português.', hash: 'c'.repeat(64),
    }).select('id').single();
    if (revision.error) throw revision.error;
    revisionId = revision.data.id;
    const snapshot = await admin.from('publications').update({ revision_id: revisionId, body: 'Novo texto em português.', hash: 'c'.repeat(64) })
      .eq('article_id', articleId);
    if (snapshot.error) throw snapshot.error;
    versionId = await addVersion('Resumo aprovado.', null);
    expect((await approve()).error?.message).toBe('LINKEDIN_CONFIRMATION_REQUIRED');
    const confirmation = await admin.rpc('confirm_linkedin_manually', {
      p_owner_id: ownerId, p_job_id: jobId, p_post_url: 'https://www.linkedin.com/feed/update/urn:li:activity:12345/',
    });
    expect(confirmation.error).toBeNull();
    expect((await approve()).error?.message).toBe('LINKEDIN_ALREADY_PUBLISHED');
  });

  it('an expired lease after send intent cannot dispatch again', async () => {
    const { jobId, leaseToken } = await lease();
    const intent = await admin.rpc('begin_linkedin_send', { p_job_id: jobId, p_lease_token: leaseToken, p_site_origin: root });
    expect(intent.error).toBeNull();
    expect(intent.data).toHaveProperty('encrypted_token');
    const update = await admin.from('jobs').update({ lease_until: '2000-01-01T00:00:00Z' }).eq('id', jobId);
    expect(update.error).toBeNull();
    await admin.rpc('claim_job');
    const current = await admin.from('jobs').select('status').eq('id', jobId).single();
    expect(current.data).toEqual({ status: 'uncertain' });
  });

  it('expired_token_requires_reconnect', async () => {
    const { jobId, leaseToken } = await lease();
    const expiry = await admin.from('linkedin_connections').update({ expires_at: '2000-01-01T00:00:00Z' }).eq('owner_id', ownerId);
    expect(expiry.error).toBeNull();
    const post = fakePost(() => new Response(null, { status: 500 }));
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'failed', externalId: null });
    expect(post).not.toHaveBeenCalled();
    const job = await admin.from('jobs').select('error_code').eq('id', jobId).single();
    expect(job.data).toEqual({ error_code: 'LINKEDIN_RECONNECT_REQUIRED' });
  });
});
