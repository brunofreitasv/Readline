import 'server-only';

import { BufferError, type BufferVerifiedIdentity } from './buffer-client';

type ProviderHealth = 'healthy' | 'invalid_key' | 'insufficient_scope' | 'rate_limited' | 'unavailable';
type ChannelStatus = 'unknown' | 'healthy' | 'disconnected' | 'locked' | 'paused' | 'no_permission';
type ChannelCheck = {
  isDisconnected: boolean; isLocked: boolean; isQueuePaused: boolean; allowedActions: readonly string[];
};

export function mapBufferProviderHealth(...failure: [] | [unknown]): ProviderHealth {
  if (!failure.length) return 'healthy';
  const [error] = failure;
  if (error instanceof BufferError) {
    switch (error.code) {
      case 'invalid_key':
      case 'insufficient_scope':
      case 'rate_limited': return error.code;
    }
  }
  return 'unavailable';
}

export function mapBufferChannelHealth(
  channel: ChannelCheck | null,
): { health: ChannelStatus; canPublish: boolean; canRead: boolean } {
  if (!channel) return { health: 'unknown', canPublish: false, canRead: false };

  const canRead = channel.allowedActions.includes('readUpdates');
  const canSchedule = channel.allowedActions.includes('scheduleUpdates');
  const health = channel.isDisconnected ? 'disconnected'
    : channel.isLocked ? 'locked'
    : channel.isQueuePaused ? 'paused'
    : !canRead || !canSchedule ? 'no_permission' : 'healthy';
  return { health, canPublish: health === 'healthy', canRead };
}

export function getBufferKeyExpiryWarning(
  declaredDate: string | null | undefined,
  now = new Date(),
): 'expiring_soon' | 'declared_date_passed' | null {
  if (!declaredDate || !/^\d{4}-\d{2}-\d{2}$/.test(declaredDate)) return null;
  const date = new Date(`${declaredDate}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== declaredDate) return null;
  const days = (date.valueOf() - Date.parse(now.toISOString().slice(0, 10))) / 86_400_000;
  if (days < 0) return 'declared_date_passed';
  return days <= 7 ? 'expiring_soon' : null;
}

export function lostBufferBinding(binding: { accountId: string | null; organizationId: string | null }, observed: BufferVerifiedIdentity) {
  return binding.accountId !== null && binding.organizationId !== null
    && (binding.accountId !== observed.id || !observed.organizations.some(org => org.id === binding.organizationId))
    ? { health: 'binding_lost' as const, observedAccountId: observed.id, boundOrganizationId: binding.organizationId }
    : null;
}

export function lostBufferBindingFromError(binding: { accountId: string | null; organizationId: string | null }, error: unknown) {
  return error instanceof BufferError && error.verifiedIdentity ? lostBufferBinding(binding, error.verifiedIdentity) : null;
}
