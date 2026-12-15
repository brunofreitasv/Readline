'use server';

import { requireOwner } from '@/features/auth/owner';
import { getArticleSourceLocale, getCurrentRevision, getHistory, promoteSource, saveRevision, softDeleteArticle } from './repository';
import type { Locale, RevisionInput } from './types';
import { renderMarkdown } from '@/lib/markdown';

export async function saveRevisionAction(input: RevisionInput, expectedHeadId: string | null, targetSlugOverride?: string) {
  const owner = await requireOwner();
  return saveRevision(owner, input, expectedHeadId, targetSlugOverride);
}

export async function deleteDraftAction(articleId: string) {
  const owner = await requireOwner();
  await softDeleteArticle(owner, articleId);
}

export async function renderMarkdownAction(markdown: string) {
  await requireOwner();
  return renderMarkdown(markdown);
}

export async function loadLocaleAction(articleId: string, locale: Locale) {
  const owner = await requireOwner();
  if (!articleId) return { current: null, history: [], original: null, draft: null };
  const sourceLocale = await getArticleSourceLocale(owner, articleId);
  const [current, history, otherOriginal] = await Promise.all([
    getCurrentRevision(owner, articleId, locale),
    getHistory(owner, articleId, locale),
    locale === sourceLocale ? null : getCurrentRevision(owner, articleId, sourceLocale),
  ]);
  const original = locale === sourceLocale ? current : otherOriginal;
  const draft: RevisionInput = current ?? { articleId, locale, title: '', body: '',
    slug: otherOriginal?.slug ?? '', tags: otherOriginal?.tags ?? [], sourceRevisionId: otherOriginal?.id ?? null };
  return { current, history, original, draft };
}

export async function promoteSourceAction(articleId: string, locale: Locale, expectedOriginalId: string, expectedChosenId: string) {
  const owner = await requireOwner();
  return promoteSource(owner, articleId, locale, expectedOriginalId, expectedChosenId);
}
