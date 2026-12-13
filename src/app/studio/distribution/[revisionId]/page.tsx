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
  if (!data) return <main className="shell studio-main" id="studio-content" tabIndex={-1}>
    <h1>Distribuição</h1>
    <p>Publique esta revisão no blog para preparar os canais externos.</p>
    <Link href="/studio">Voltar ao estúdio</Link>
  </main>;
  const revision: Revision = {
    id: data.revision_id, articleId: data.article_id, title: data.title, slug: data.slug, body: data.body,
    tags: data.tags, hash: data.hash, locale: data.locale, createdAt: data.published_at,
    sourcePtRevisionId: data.source_pt_revision_id,
  };
  return <main className="shell studio-main" id="studio-content" tabIndex={-1}>
    <Link href={`/studio/articles/${revision.articleId}`}>Voltar ao editor</Link>
    <h1>{revision.title}</h1>
    <ChannelPanel owner={owner} revision={revision} />
  </main>;
}
