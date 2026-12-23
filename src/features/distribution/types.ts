import type { PreviewValidationReason } from '@/features/observability/events';
import type { CopyField, CopyFields } from './copy-validation';

// Browser-safe Buffer DTOs. No authentication material, worker leases,
// provider response bodies or unpublished article content cross this boundary.
export type DistributionMode = 'draft' | 'live';
export type ChannelService = 'twitter' | 'linkedin' | 'substack';
export type DestinationStatus = 'pending' | 'generating' | 'awaiting_approval' | 'ready' | 'armed'
  | 'draft' | 'scheduled' | 'sending' | 'sent' | 'error' | 'uncertain' | 'skipped' | 'retired';
export type BufferPostStatus = 'draft' | 'needs_approval' | 'scheduled' | 'sending' | 'sent' | 'error';
export type BufferProviderHealth = 'unknown' | 'healthy' | 'invalid_key' | 'insufficient_scope' | 'rate_limited' | 'unavailable';
export type BufferChannelHealth = 'unknown' | 'healthy' | 'disconnected' | 'locked' | 'paused' | 'no_permission';
export type BufferErrorCode = 'AI_UNAVAILABLE' | 'BUDGET_EXCEEDED' | 'INVALID_PREVIEW' | 'PREVIEW_FAILED'
  | 'ATTEMPTS_EXHAUSTED' | 'PROVIDER_BLOCKED' | 'PROVIDER_REJECTED' | 'PROVIDER_UNCERTAIN'
  | 'PROVIDER_POST_ERROR' | 'STALE_INTENT';

export type DistributionChannel = {
  channelId: string;
  service: ChannelService;
  name: string;
  selected: boolean;
  health: BufferChannelHealth;
  canPublish: boolean;
  canRead: boolean;
  checkedAt: string;
};

export type DistributionSettings = {
  generation: number;
  enabled: boolean;
  mode: DistributionMode;
  accountId: string | null;
  organizationId: string | null;
  keyExpiry: string | null;
  rateLimitedUntil?: string | null;
  providerHealth: BufferProviderHealth;
  checkedAt: string | null;
  channels: DistributionChannel[];
};

export type SelectedChannel = {
  accountId: string;
  organizationId: string;
  channelId: string;
  service: ChannelService;
  generation: number;
  mode: DistributionMode;
};

export type DistributionDestination = SelectedChannel & {
  eventId: string;
  channelName: string;
  requiresApproval: boolean;
  status: DestinationStatus;
  previewText: string | null;
  previewHash: string | null;
  previewVersion: number;
  previewFields: CopyFields | null;
  validationReason: PreviewValidationReason | null;
  validationField: CopyField | null;
  canEditPreview: boolean;
  approvedAt: string | null;
  armedAt: string | null;
  providerStatus: BufferPostStatus | null;
  removedFromBuffer?: boolean;
  externalUrl: string | null;
  dueAt: string | null;
  sentAt: string | null;
  checkedAt: string | null;
  canConsult: boolean;
  errorCode: BufferErrorCode | null;
};

export type DistributionEvent = {
  eventId: string;
  revisionId: string;
  publicationVersion: number;
  locale: 'pt' | 'en' | null;
  slug: string;
  canonicalUrl?: string | null;
  publishedAt: string;
  legacy: boolean;
  current: boolean;
  canRetryPreview: boolean;
  destinations: DistributionDestination[];
};

export type ArticleDistribution = {
  articleId: string;
  events: DistributionEvent[];
};

export type BufferSettingsView = {
  settings: DistributionSettings | null;
  configured: boolean;
  runtimeMode: DistributionMode | null;
  observedAt: number;
};

export type BufferConsultResult = 'updated' | 'unavailable' | 'limited' | 'failed';
