'use server';

import { requireOwner } from '@/features/auth/owner';
import { saveRevision, softDeleteArticle } from './repository';
import type { RevisionInput } from './types';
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
