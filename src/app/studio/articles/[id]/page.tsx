import { requireOwner } from '@/features/auth/owner';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { ArticleEditor } from '@/features/articles/editor';
import { getCurrentRevision, getHistory } from '@/features/articles/repository';

export default async function ArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const owner = await requireOwner();
  const { id } = await params;
  if (id !== 'new') {
    if (!z.uuid().safeParse(id).success) notFound();
    const client = await createClient();
    const { data, error } = await client.from('articles').select('id')
      .eq('id', id).eq('owner_id', owner.id).is('deleted_at', null).maybeSingle();
    if (error) throw new Error('ARTICLE_READ_FAILED');
    if (!data) notFound();
  }
  const current = id === 'new' ? null : await getCurrentRevision(owner, id, 'pt');
  const history = id === 'new' ? [] : await getHistory(owner, id, 'pt');
  const initial = current
    ? { articleId: current.articleId, locale: current.locale, title: current.title, slug: current.slug, body: current.body, tags: current.tags, sourcePtRevisionId: current.sourcePtRevisionId }
    : { articleId: '', locale: 'pt' as const, title: '', slug: '', body: '', tags: [], sourcePtRevisionId: null };
  return <ArticleEditor initial={initial} current={current} history={history} />;
}
