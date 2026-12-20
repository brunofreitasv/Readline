import type { EditorialDraftReceipt } from '@/features/ai/editorial-draft-receipt';

export type Locale = 'pt' | 'en';
export type Article = { id: string; sourceLocale: Locale };
export type Channel = 'blog' | 'linkedin' | 'substack';
export type Revision = {
  id: string;
  articleId: string;
  locale: Locale;
  title: string;
  slug: string;
  body: string;
  tags: string[];
  hash: string;
  sourceRevisionId: string | null;
  createdAt: string;
  explicitTargetSlug?: boolean;
};
export type RevisionInput = Omit<Revision, 'id' | 'hash' | 'createdAt' | 'explicitTargetSlug'>;

export type ArticleDraftSnapshot = {
  initial: RevisionInput;
  current: Revision | null;
  workingToken: string | null;
  savedAt: string | null;
  recoveredConflict: boolean;
  editorialReview?: EditorialDraftReceipt | null;
};
