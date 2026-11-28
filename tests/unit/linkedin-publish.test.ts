import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../../src/lib/crypto';
import { linkedInPreview, sendLinkedIn } from '../../src/features/channels/linkedin/publish';

vi.mock('server-only', () => ({}));
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));

const key = Buffer.alloc(32, 73);
const ownerId = '08f62ef6-4a14-45b8-9354-cddf9ac84412';
const memberUrn = 'urn:li:person:fixture';
const jobId = '88068169-dbcf-4713-8044-5204aa14bd1f';
const leaseToken = '2c8908a4-07ef-4f60-b15c-e882dc567ea3';

beforeEach(() => {
  vi.stubEnv('SITE_URL', 'https://blog.example.test');
  vi.stubEnv('LINKEDIN_CLIENT_ID', 'fake-client-id');
  vi.stubEnv('LINKEDIN_CLIENT_SECRET', 'fake-client-secret');
  vi.stubEnv('LINKEDIN_TOKEN_KEY', key.toString('base64'));
  rpc.mockImplementation(async (name) => name === 'begin_linkedin_send' ? {
    data: {
      owner_id: ownerId, member_urn: memberUrn, commentary: 'Resumo @literal.\n\nhttps://blog.example.test/pt/artigos/resumo',
      api_version: '202609', encrypted_token: encryptSecret('opaque-token', key, `${ownerId}:${memberUrn}`),
    }, error: null,
  } : { error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rpc.mockReset();
});

describe('LinkedIn POST handling', () => {
  it('requires a stand-alone canonical link in the approved text', () => {
    const blogUrl = 'https://blog.example.test/en/articles/summary';
    const body = `https://example.org/redirect?to=${blogUrl}`;
    expect(linkedInPreview({ body, blogUrl })).toBe(`${body}\n\n${blogUrl}`);
    expect(linkedInPreview({ body: `Summary.\n\n${blogUrl}\n`, blogUrl })).toBe(`Summary.\n\n${blogUrl}`);
  });

  it('uses the approved post and records a known result with its external ID', async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer opaque-token');
      expect(JSON.parse(init.body as string)).toMatchObject({
        author: memberUrn, commentary: 'Resumo \\@literal.\n\nhttps://blog.example.test/pt/artigos/resumo', visibility: 'PUBLIC',
      });
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:ugcPost:123' } });
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'succeeded', externalId: 'urn:li:ugcPost:123' });
    expect(rpc).toHaveBeenLastCalledWith('finish_linkedin_send', expect.objectContaining({
      p_job_id: jobId, p_lease_token: leaseToken, p_status: 'succeeded', p_external_id: 'urn:li:ugcPost:123',
    }));
  });

  it('records a creation response without an ID as uncertain', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'uncertain', externalId: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenLastCalledWith('finish_linkedin_send', expect.objectContaining({
      p_status: 'uncertain', p_external_id: null, p_error_code: 'LINKEDIN_RESULT_UNKNOWN',
    }));
  });

  it('does not retry a timed-out LinkedIn POST', async () => {
    const fetcher = vi.fn(async () => { throw new DOMException('Request timed out', 'TimeoutError'); });
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLinkedIn(jobId, leaseToken)).resolves.toEqual({ status: 'uncertain', externalId: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
