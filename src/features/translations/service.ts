import 'server-only';

import type { Revision } from '@/features/articles/types';
import { enqueue } from '@/features/jobs/queue';
import type { Job } from '@/features/jobs/types';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import { TranslationError } from './integrity';
export { TranslationError, isTranslationCurrent, protectTranslationText, restoreTranslationText } from './integrity';

/** Queue an English draft tied to the exact Portuguese head and current English head. */
export async function requestTranslation(owner: Owner, ptRevisionId: string): Promise<Job> {
  const supabase = await createClient();
  const { data: source, error: sourceError } = await supabase.from('article_revisions')
    .select('id,article_id,locale,articles!inner(owner_id,deleted_at)')
    .eq('id', ptRevisionId).eq('articles.owner_id', owner.id).is('articles.deleted_at', null).maybeSingle();
  if (sourceError || !source || source.locale !== 'pt') throw new TranslationError('NOT_FOUND');
  const { data: ptHead, error: ptError } = await supabase.from('article_heads').select('revision_id')
    .eq('article_id', source.article_id).eq('locale', 'pt').maybeSingle();
  if (ptError || ptHead?.revision_id !== ptRevisionId) throw new TranslationError('STALE');
  const { data: enHead, error: enError } = await supabase.from('article_heads').select('revision_id')
    .eq('article_id', source.article_id).eq('locale', 'en').maybeSingle();
  if (enError) throw new TranslationError('READ_FAILED');
  return enqueue(owner, 'translation', ptRevisionId, { expectedEnRevisionId: enHead?.revision_id ?? null });
}

export async function assertTranslationCurrent(owner: Owner, revision: Revision): Promise<void> {
  if (revision.locale !== 'en' || !revision.sourcePtRevisionId) throw new TranslationError('STALE');
  const supabase = await createClient();
  const { data: article, error: articleError } = await supabase.from('articles')
    .select('owner_id,deleted_at').eq('id', revision.articleId).single();
  if (articleError || !article || article.owner_id !== owner.id || article.deleted_at) throw new TranslationError('NOT_FOUND');
  const { data: head, error } = await supabase.from('article_heads').select('revision_id')
    .eq('article_id', revision.articleId).eq('locale', 'pt').maybeSingle();
  if (error || head?.revision_id !== revision.sourcePtRevisionId) throw new TranslationError('STALE');
}
