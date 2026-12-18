import { expect, it } from 'vitest';
import { BufferError } from '@/features/distribution/buffer-client';
import { mapBufferProviderHealth, mapBufferChannelHealth, getBufferKeyExpiryWarning } from '@/features/distribution/health';

const channel = {
  isDisconnected: false, isLocked: false, isQueuePaused: false,
  allowedActions: ['scheduleUpdates', 'readUpdates'],
};

it('reports API permission and temporary availability independently of channel disconnection', () => {
  expect(mapBufferProviderHealth()).toBe('healthy');
  expect(mapBufferProviderHealth(new BufferError('invalid_key'))).toBe('invalid_key');
  expect(mapBufferProviderHealth(new BufferError('insufficient_scope'))).toBe('insufficient_scope');
  expect(mapBufferProviderHealth(new BufferError('rate_limited'))).toBe('rate_limited');
  expect(mapBufferProviderHealth(new BufferError('unavailable'))).toBe('unavailable');
  expect(mapBufferProviderHealth(new BufferError('invalid_response'))).toBe('unavailable');
  expect(mapBufferChannelHealth(null)).toEqual({ health: 'unknown', canPublish: false, canRead: false });
});

it.each([
  [channel, 'healthy', true, true],
  [{ ...channel, isDisconnected: true }, 'disconnected', false, true],
  [{ ...channel, isLocked: true }, 'locked', false, true],
  [{ ...channel, isQueuePaused: true }, 'paused', false, true],
  [{ ...channel, allowedActions: ['readUpdates'] }, 'no_permission', false, true],
  [{ ...channel, allowedActions: ['scheduleUpdates'] }, 'no_permission', false, false],
])('normalizes channel health and permission independently', (channel, health, canPublish, canRead) => {
  expect(mapBufferChannelHealth(channel)).toEqual({ health, canPublish, canRead });
});

it('derives advisory expiry only from explicit valid operator-entered dates', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  expect(getBufferKeyExpiryWarning(null, now)).toBeNull();
  expect(getBufferKeyExpiryWarning('2026-02-31', now)).toBeNull();
  expect(getBufferKeyExpiryWarning('2026-12-24', now)).toBeNull();
  expect(getBufferKeyExpiryWarning('2026-12-23', now)).toBe('expiring_soon');
  expect(getBufferKeyExpiryWarning('2026-12-16', now)).toBe('expiring_soon');
  expect(getBufferKeyExpiryWarning('2026-12-15', now)).toBe('declared_date_passed');
});
