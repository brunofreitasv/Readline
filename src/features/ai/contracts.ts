import type { Revision } from '@/features/articles/types';

export const REVIEW_LIMITS = { characters: 100_000, claims: 10, outputTokens: 8_192 } as const;

export type Evidence = {
  url: string;
  title: string;
  consultedAt: string;
  excerpt: string | null;
  supportId: string | null;
  relation?: 'supports' | 'challenges' | 'qualifies';
};

export type Finding = {
  id: string;
  quote: string;
  category: 'fact' | 'experiment' | 'opinion';
  status: 'supported' | 'contradicted' | 'inconclusive';
  explanation: string;
  suggestion: string | null;
  evidence: Evidence[];
  searchQuery?: string;
};

export type Usage = { inputTokens: number; outputTokens: number; searchRequests: number; model: string };
export type ReviewResult = { findings: Finding[]; usage: Usage; searchAttributions: string | null };

export type AdaptationChannel = 'linkedin' | 'substack';

export interface AiProvider {
  review(input: { revision: Revision; finding?: Finding; sources?: Evidence[] }, signal: AbortSignal): Promise<ReviewResult>;
  adapt(revision: Revision, channel: AdaptationChannel, blogUrl: string, signal: AbortSignal): Promise<{ body: string; usage: Usage }>;
}
