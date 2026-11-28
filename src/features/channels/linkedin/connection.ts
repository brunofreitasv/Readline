import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { createAdminClient } from '../../../lib/supabase/admin';
import { encryptSecret } from '../../../lib/crypto';
import type { Owner } from '../../auth/owner';
import { buildLinkedInAuthorizationUrl, exchangeLinkedInCode, readLinkedInOAuthConfig } from './oauth';

const STATE_TTL_MS = 10 * 60 * 1000;
const digest = (state: string) => createHash('sha256').update(state).digest('hex');

export async function startLinkedInConnect(owner: Owner): Promise<string> {
  const config = readLinkedInOAuthConfig();
  if (!config) throw new Error('NOT_CONFIGURED');
  const state = randomBytes(32).toString('base64url');
  const { error } = await createAdminClient().from('linkedin_oauth_states').upsert({
    owner_id: owner.id, state_digest: digest(state), expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(), claimed_at: null,
  });
  if (error) throw new Error('LINKEDIN_STATE_SAVE_FAILED');
  return buildLinkedInAuthorizationUrl(config, state);
}

export async function completeLinkedInConnect(owner: Owner, code: string, state: string): Promise<void> {
  const config = readLinkedInOAuthConfig();
  if (!config) throw new Error('NOT_CONFIGURED');
  if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !code || code.length > 1024) throw new Error('LINKEDIN_INVALID_STATE');
  const client = createAdminClient();
  const stateDigest = digest(state);
  const claim = await client.rpc('claim_linkedin_oauth_state', { p_owner_id: owner.id, p_state_digest: stateDigest });
  if (claim.error || claim.data !== true) throw new Error('LINKEDIN_INVALID_STATE');
  const grant = await exchangeLinkedInCode(config, code);
  const encrypted = encryptSecret(grant.token, config.key, `${owner.id}:${grant.memberUrn}`);
  const saved = await client.rpc('save_linkedin_connection', {
    p_owner_id: owner.id, p_state_digest: stateDigest, p_member_urn: grant.memberUrn,
    p_encrypted_token: encrypted, p_expires_at: grant.expiresAt.toISOString(), p_scopes: grant.scopes,
  });
  if (saved.error) throw new Error('LINKEDIN_CONNECTION_SAVE_FAILED');
}

export async function getLinkedInConnection(owner: Owner): Promise<{
  status: 'disconnected' | 'connected' | 'expired'; memberUrn: string | null;
}> {
  const { data, error } = await createAdminClient().from('linkedin_connections')
    .select('member_urn,expires_at').eq('owner_id', owner.id).maybeSingle();
  if (error) throw new Error('LINKEDIN_CONNECTION_READ_FAILED');
  if (!data) return { status: 'disconnected', memberUrn: null };
  return { status: Date.parse(data.expires_at) > Date.now() ? 'connected' : 'expired', memberUrn: data.member_urn };
}

export async function disconnectLinkedIn(owner: Owner): Promise<void> {
  const { error } = await createAdminClient().rpc('disconnect_linkedin', { p_owner_id: owner.id });
  if (error) throw new Error('LINKEDIN_DISCONNECT_FAILED');
}
