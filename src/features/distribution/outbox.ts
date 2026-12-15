import 'server-only';

import { createAdminClient } from '@/lib/supabase/admin';
import { deliverPublicationEvent, loadDistributionConfig, type OutboxGateway } from './delivery';

export const publicationEventIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function runPublicationOutbox(): Promise<{ processed: boolean }> {
  const config = loadDistributionConfig();
  if (!config) return { processed: false };
  const db = createAdminClient();
  const gateway: OutboxGateway = {
    async claim() {
      const { data, error } = await db.rpc('claim_publication_event');
      if (error) throw new Error('OUTBOX_CLAIM_FAILED');
      return data;
    },
    async prepare(eventId, leaseToken, canonicalUrl) {
      const { data, error } = await db.rpc('prepare_publication_event',
        { p_event_id: eventId, p_lease_token: leaseToken, p_canonical_url: canonicalUrl });
      if (error) throw new Error('OUTBOX_PREPARE_FAILED');
      return data;
    },
    async finish(eventId, leaseToken, outcome) {
      const { data, error } = await db.rpc('finish_publication_event',
        { p_event_id: eventId, p_lease_token: leaseToken, p_outcome: outcome });
      if (error || typeof data !== 'boolean') throw new Error('OUTBOX_FINISH_FAILED');
      return data;
    },
  };
  return { processed: await deliverPublicationEvent(gateway, config) };
}

export async function isPublicationEventCurrent(eventId: string): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc('publication_event_is_current', { p_event_id: eventId });
  if (error || typeof data !== 'boolean') throw new Error('OUTBOX_STATUS_FAILED');
  return data;
}
