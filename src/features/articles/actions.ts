'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { requireOwner } from '@/features/auth/owner';
import { ArticleError, getArticleDraftSnapshot, getArticleSourceLocale, saveWorkingArticle } from './repository';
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

export async function changeArticleLifecycle(articleId: string, intent: 'archive' | 'delete' | 'restore' | 'retry') {
  if (!(await isSameOriginRequest()) || !z.uuid().safeParse(articleId).success
    || !['archive', 'delete', 'restore', 'retry'].includes(intent)) throw new Error('INVALID_ARTICLE_ACTION');
  await requireOwner();
  const client = await createClient();
  const { error } = intent === 'restore' ? await client.rpc('restore_archived_article', { p_article_id: articleId })
    : intent === 'retry' ? await client.rpc('retry_article_removal', { p_article_id: articleId })
    : await client.rpc('request_article_removal', { p_article_id: articleId, p_intent: intent });
  if (error) throw new Error('ARTICLE_ACTION_FAILED');
  if (intent === 'archive' || intent === 'delete') {
    for (const path of ['/', '/pt', '/en', '/pt/blog', '/en/blog', '/pt/rss.xml', '/en/rss.xml', '/sitemap.xml']) revalidatePath(path);
    for (const path of ['/pt/artigos/[slug]', '/en/articles/[slug]']) revalidatePath(path, 'page');
  }
  revalidatePath('/studio');
  revalidatePath(`/studio/articles/${articleId}`);
}

export async function confirmBufferRemovalAbsence(articleId: string, destinationId: string, postId: string) {
  const input = z.tuple([z.uuid(), z.uuid(), z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/)]);
  if (!(await isSameOriginRequest()) || !input.safeParse([articleId, destinationId, postId]).success) {
    throw new Error('INVALID_ARTICLE_ACTION');
  }
  await requireOwner();
  const client = await createClient();
  const { data, error } = await client.rpc('confirm_buffer_removal_absence', {
    p_article_id: articleId, p_destination_id: destinationId, p_post_id: postId,
  });
  if (error) throw new Error('ARTICLE_ACTION_FAILED');
  revalidatePath(`/studio/articles/${articleId}`);
  return data === true;
}

export async function renderMarkdownAction(markdown: string) {
  await requireOwner();
  return renderMarkdown(markdown);
}
