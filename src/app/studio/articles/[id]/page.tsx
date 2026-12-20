import { requireOwner } from '@/features/auth/owner';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { ArticleEditionArchive } from '@/features/articles/edition-archive';
import { ArticleEditor } from '@/features/articles/editor';
import { ArticleDiagnostics } from '@/features/observability/diagnostic-timeline';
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
    if (!data) notFound();
    sourceLocale = data.source_locale as Locale;
  }
  const [draft, originalHistory, alternateHistory] = await Promise.all([
    getArticleDraftSnapshot(owner, id === 'new' ? '' : id, sourceLocale),
    id === 'new' ? [] : getHistory(owner, id, sourceLocale),
    id === 'new' ? [] : getHistory(owner, id, sourceLocale === 'pt' ? 'en' : 'pt'),
  ]);
  const history = [...originalHistory, ...alternateHistory].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return <ArticleEditor {...draft} history={history}
    archivedEditions={id !== 'new' ? <ArticleEditionArchive articleId={id} /> : null}
    articleDiagnostics={id !== 'new' ? <ArticleDiagnostics key={id} articleId={id} /> : null} />;
}
