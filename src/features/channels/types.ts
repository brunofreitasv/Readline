import type { Locale } from '@/features/articles/types';
import type { AdaptationChannel } from '@/features/ai/contracts';

export type ChannelVersion = {
  id: string;
  revisionId: string;
  locale: Locale;
  channel: AdaptationChannel;
  body: string;
  hash: string;
  blogUrl: string;
  createdAt: string;
};
