import { requireOwner } from '@/features/auth/owner';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { ArticleEditionArchive } from '@/features/articles/edition-archive';
import { ArticleEditor } from '@/features/articles/editor';
import { loadPublishedTranslation } from '@/features/translations/service';
import type { Locale } from '@/features/articles/types';
import { getCurrentRevision, getHistory } from '@/features/articles/repository';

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
  const [current, originalHistory, alternateHistory, edition] = id === 'new' ? [null, [], [], null] as const : await Promise.all([
    getCurrentRevision(owner, id, sourceLocale),
    getHistory(owner, id, sourceLocale),
    getHistory(owner, id, sourceLocale === 'pt' ? 'en' : 'pt'),
    loadPublishedTranslation(owner, id).catch(() => null),
  ]);
  const history = [...originalHistory, ...alternateHistory].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const initial = current
    ? { articleId: current.articleId, locale: current.locale, title: current.title, slug: current.slug, body: current.body, tags: current.tags, sourceRevisionId: current.sourceRevisionId }
    : { articleId: '', locale: sourceLocale, title: '', slug: '', body: '', tags: [], sourceRevisionId: null };
  return <ArticleEditor initial={initial} current={current} history={history} edition={edition}
    archivedEditions={id !== 'new' ? <ArticleEditionArchive articleId={id} /> : null} />;
}
