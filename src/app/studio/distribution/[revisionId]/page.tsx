import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { requireOwner } from '@/features/auth/owner';
import type { Revision } from '@/features/articles/types';
import { ChannelPanel } from '@/features/channels/panel';
import { createClient } from '@/lib/supabase/server';

export default async function DistributionPage({ params }: { params: Promise<{ revisionId: string }> }) {
  const owner = await requireOwner();
  const { revisionId } = await params;
  if (!z.uuid().safeParse(revisionId).success) notFound();
  const client = await createClient();
  const { data, error } = await client.from('publications')
    .select('revision_id,article_id,title,slug,body,tags,hash,locale,published_at,source_pt_revision_id')
    .eq('revision_id', revisionId).is('withdrawn_at', null).maybeSingle();
  if (error) throw new Error('PUBLICATION_READ_FAILED');
  if (!data) return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Distribuição</h1>
    <div className="studio-panel">
      <p className="studio-feedback" role="status">Publique esta revisão no blog para preparar os canais externos.</p>
      <div className="studio-actions">
        <Link className="studio-button" href="/studio">Voltar ao estúdio</Link>
      </div>
    </div>
  </main>;
  const revision: Revision = {
    id: data.revision_id, articleId: data.article_id, title: data.title, slug: data.slug, body: data.body,
    tags: data.tags, hash: data.hash, locale: data.locale, createdAt: data.published_at,
    sourcePtRevisionId: data.source_pt_revision_id,
  };
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <header className="studio-stack">
      <div className="studio-actions">
        <Link className="studio-button" href={`/studio/articles/${revision.articleId}`}>Voltar ao editor</Link>
      </div>
      <h1 lang={revision.locale}>{revision.title}</h1>
    </header>
    <ChannelPanel owner={owner} revision={revision} />
  </main>;
}
