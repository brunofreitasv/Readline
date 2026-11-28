import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getLinkedInConnection } from '../../src/features/channels/linkedin/connection';
import { integrationClient, requiredIntegrationEnv } from './fixtures';

let admin: ReturnType<typeof integrationClient>;
let ownerId: string;
let fixtureState: string | undefined;
let fixtureMember: string | undefined;

async function newState() {
  const digest = createHash('sha256').update(randomBytes(32)).digest('hex');
  const saved = await admin.from('linkedin_oauth_states').insert({
    owner_id: ownerId, state_digest: digest, expires_at: new Date(Date.now() + 600_000).toISOString(),
  });
  if (saved.error) throw saved.error;
  fixtureState = digest;
  return digest;
}

describe('LinkedIn connections (local Supabase)', () => {
  beforeAll(() => {
    admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    ownerId = requiredIntegrationEnv('TEST_OWNER_USER_ID');
  });

  afterEach(async () => {
    if (fixtureState) {
      const { error } = await admin.from('linkedin_oauth_states').delete().eq('owner_id', ownerId).eq('state_digest', fixtureState);
      if (error) throw error;
      fixtureState = undefined;
    }
    if (fixtureMember) {
      const { error } = await admin.from('linkedin_connections').delete().eq('owner_id', ownerId).eq('member_urn', fixtureMember);
      if (error) throw error;
      fixtureMember = undefined;
    }
  });

  it('rejects_oauth_state_reuse', async () => {
    const digest = await newState();
    const consume = () => admin.rpc('claim_linkedin_oauth_state', { p_owner_id: ownerId, p_state_digest: digest });
    const results = await Promise.all([consume(), consume()]);
    expect(results.map((result) => result.data).sort()).toEqual([false, true]);
  });

  it('rejects_other_owner_callback', async () => {
    const digest = await newState();
    const other = await admin.rpc('claim_linkedin_oauth_state', {
      p_owner_id: '55fc7849-751d-4d26-9929-6510661fea23', p_state_digest: digest,
    });
    expect(other.data).toBe(false);
    const owner = await admin.rpc('claim_linkedin_oauth_state', { p_owner_id: ownerId, p_state_digest: digest });
    expect(owner.data).toBe(true);
  });

  it('returns expired without exposing access token material', async () => {
    const memberUrn = `urn:li:person:fixture-${randomUUID()}`;
    const { error } = await admin.from('linkedin_connections').insert({
      owner_id: ownerId, member_urn: memberUrn, encrypted_token: 'ciphertext-fixture',
      expires_at: new Date(Date.now() - 600_000).toISOString(), scopes: ['w_member_social'],
    });
    if (error) throw error;
    fixtureMember = memberUrn;
    expect(await getLinkedInConnection({ id: ownerId })).toEqual({ status: 'expired', memberUrn });
    const browser = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    const secret = await browser.from('linkedin_connections').select('encrypted_token');
    expect(secret.error).toBeTruthy();
  });
});
