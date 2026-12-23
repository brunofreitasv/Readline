
export const REVIEW_LIMITS = { characters: 100_000, claims: 10, outputTokens: 8_192 } as const;

export type Evidence = {
  url: string;
  title: string;
  consultedAt: string;
  excerpt: string | null;
  supportId: string | null;
  relation?: 'supports' | 'challenges' | 'qualifies';
  provenance?: 'tavily_snippet';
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

// V2 supplements the legacy fields so persisted v1 evidence stays readable.
export const EDITORIAL_CATEGORIES = ['clarity', 'structure', 'grammar', 'repetition', 'argument'] as const;
export type EditorialCategory = typeof EDITORIAL_CATEGORIES[number];
export type FactualOutcome = 'supported' | 'challenged' | 'mixed' | 'insufficient';
export type ReviewV2Finding = Finding & (
  | { phase: 'editorial'; editorialCategory: EditorialCategory; outcome: 'suggestion'; suggestion: string }
  | { phase: 'factual'; editorialCategory: null; outcome: FactualOutcome; suggestion: string | null; searchHint?: string }
);
export type FactualClaim = Extract<ReviewV2Finding, { phase: 'factual' }>;
export type ReviewPhaseStatus = 'disabled' | 'unavailable' | 'not_started' | 'pending' | 'completed' | 'failed' | 'cancelled';
export type EditorialCounts = { proposed: number; accepted: number };
export type ReviewStepResult<T extends ReviewV2Finding = ReviewV2Finding> = { findings: T[]; usage: Usage; editorialCounts?: EditorialCounts };
