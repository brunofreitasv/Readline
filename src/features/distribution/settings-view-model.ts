import 'server-only';

import { readBufferConfig } from './config';
import type { BufferSettingsView, DistributionSettings } from './types';

export function bufferSettingsView(settings: DistributionSettings | null, config = readBufferConfig()): BufferSettingsView {
  return { settings, configured: config !== null, runtimeMode: config?.mode ?? null, observedAt: Date.now() };
}
