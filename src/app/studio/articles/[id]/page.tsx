import { requireOwner } from '@/features/auth/owner';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { ArticleEditionArchive } from '@/features/articles/edition-archive';
import { ArticleRemovalPanel, type ArticleRemoval } from '@/features/articles/removal-panel';
import { ArticleEditor } from '@/features/articles/editor';
import type { Locale } from '@/features/articles/types';
import { getArticleDraftSnapshot, getHistory } from '@/features/articles/repository';

export default async function ArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const owner = await requireOwner();
  const { id } = await params;
  let sourceLocale: Locale = 'pt';
  if (id !== 'new') {
    if (!z.uuid().safeParse(id).success) notFound();
    const client = await createClient();
    const { data, error } = await client.from('articles').select('source_locale')
      .eq('id', id).eq('owner_id', owner.id).is('deleted_at', null).maybeSingle();
    if (error) throw new Error('ARTICLE_READ_FAILED');
    if (!data) {
      const removal = await client.rpc('owner_article_removal', { p_article_id: id });
      if (removal.error) throw new Error('ARTICLE_REMOVAL_READ_FAILED');
      if (!removal.data) notFound();
      return <ArticleRemovalPanel articleId={id} removal={removal.data as ArticleRemoval} />;
    }
    sourceLocale = data.source_locale as Locale;
  }
  const [draft, originalHistory, alternateHistory] = await Promise.all([
    getArticleDraftSnapshot(owner, id === 'new' ? '' : id, sourceLocale),
    id === 'new' ? [] : getHistory(owner, id, sourceLocale),
    id === 'new' ? [] : getHistory(owner, id, sourceLocale === 'pt' ? 'en' : 'pt'),
  ]);
  const history = [...originalHistory, ...alternateHistory].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return <ArticleEditor {...draft} history={history}
    archivedEditions={id !== 'new' ? <ArticleEditionArchive articleId={id} /> : null} />;
}
