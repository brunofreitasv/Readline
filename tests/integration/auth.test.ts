import { describe, expect, it } from 'vitest';
import { integrationClient, requiredIntegrationEnv } from './fixtures';

describe('owner access policy (local Supabase)', () => {
  it('rejects_non_owner and returns no private rows to anon or another account', async () => {
    const ownerId = requiredIntegrationEnv('TEST_OWNER_USER_ID');
    const anonymous = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY');
    const owner = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    const other = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OTHER_ACCESS_TOKEN');

    const [anonRead, ownerRead, otherRead] = await Promise.all([
      anonymous.from('owners').select('user_id'),
      owner.from('owners').select('user_id'),
      other.from('owners').select('user_id'),
    ]);
    expect(anonRead.error).toBeTruthy();
    expect(ownerRead.error).toBeNull();
    expect(ownerRead.data).toEqual([{ user_id: ownerId }]);
    expect(otherRead.error).toBeNull();
    expect(otherRead.data).toEqual([]);
  });
});
