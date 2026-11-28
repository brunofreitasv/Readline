'use server';

import { requireOwner } from '@/features/auth/owner';
import { getCurrentRevision, getHistory, saveRevision, softDeleteArticle } from './repository';
import type { Locale, RevisionInput } from './types';
import { renderMarkdown } from '@/lib/markdown';

export async function saveRevisionAction(input: RevisionInput, expectedHeadId: string | null) {
  const owner = await requireOwner();
  return saveRevision(owner, input, expectedHeadId);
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
  if (!articleId) return { current: null, history: [] };
  const [current, history] = await Promise.all([getCurrentRevision(owner, articleId, locale), getHistory(owner, articleId, locale)]);
  return { current, history };
}
