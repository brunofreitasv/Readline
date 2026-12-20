'use server';

import { requireOwner } from '@/features/auth/owner';
import { ArticleError, getArticleDraftSnapshot, getArticleSourceLocale, saveWorkingArticle, softDeleteArticle } from './repository';
import type { Revision, RevisionInput } from './types';
import { renderMarkdown } from '@/lib/markdown';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { z } from 'zod';

const workingInput = z.object({
  articleId: z.uuid(), locale: z.enum(['pt', 'en']), title: z.string().max(1000), slug: z.string().max(200),
  body: z.string().max(100000), tags: z.array(z.string().max(200)).max(100), sourceRevisionId: z.null(),
});

type SaveWorkingArticleResult =
  | { ok: true; token: string | null; revision: Revision | null; savedAt: string | null }
  | { ok: false; code: 'FAILED' | 'CONFLICT' };

export async function saveWorkingArticleAction(input: RevisionInput, expectedHeadId: string | null,
  expectedToken: string | null, checkpoint: boolean): Promise<SaveWorkingArticleResult> {
  if (!(await isSameOriginRequest())) return { ok: false, code: 'FAILED' } as const;
  await requireOwner();
  const parsed = workingInput.safeParse(input);
  const uuid = z.uuid().nullable();
  if (!parsed.success || !uuid.safeParse(expectedHeadId).success || !uuid.safeParse(expectedToken).success
    || typeof checkpoint !== 'boolean') return { ok: false, code: 'FAILED' } as const;
  try {
    return { ok: true, ...await saveWorkingArticle(parsed.data, expectedHeadId, expectedToken, checkpoint) } as const;
  } catch (error) {
    return { ok: false, code: error instanceof ArticleError && error.code === 'CONFLICT' ? 'CONFLICT' : 'FAILED' } as const;
  }
}

export async function loadArticleDraftAction(articleId: string) {
  const owner = await requireOwner();
  if (!z.uuid().safeParse(articleId).success) throw new Error('INVALID_ARTICLE');
  const locale = await getArticleSourceLocale(owner, articleId);
  return getArticleDraftSnapshot(owner, articleId, locale);
}

export async function deleteDraftAction(articleId: string) {
  const owner = await requireOwner();
  await softDeleteArticle(owner, articleId);
}

export async function renderMarkdownAction(markdown: string) {
  await requireOwner();
  return renderMarkdown(markdown);
}
