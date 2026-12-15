import type { Revision } from '@/features/articles/types';

export type PublishedArticle = Revision & {
  revisionId: string;
  editionKind: 'legacy' | 'ai_translation';
  translationSourcePublishedAt: string | null;
};

export function editionRelation(article: PublishedArticle, counterpart: PublishedArticle | null):
  'current' | 'stale' | 'unavailable' | 'unrelated' {
  if (!counterpart) return 'unavailable';
  if (article.articleId !== counterpart.articleId || article.locale === counterpart.locale) return 'unrelated';
  const [original, translation] = article.sourceRevisionId ? [counterpart, article] : [article, counterpart];
  if (original.sourceRevisionId || !translation.sourceRevisionId) return 'unrelated';
  if (translation.sourceRevisionId !== original.revisionId) return 'stale';
  return translation.editionKind === 'ai_translation' && translation.translationSourcePublishedAt !== original.createdAt
    ? 'stale' : 'current';
}

export function isHistoricalEdition(article: PublishedArticle): boolean {
  return article.sourceRevisionId !== null || article.editionKind !== 'legacy';
}
