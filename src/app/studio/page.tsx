import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import { LinkedInConnectionPanel } from '@/features/channels/linkedin/panel';

export default async function StudioPage({ searchParams }: { searchParams: Promise<{ linkedin?: string | string[] }> }) {
  const owner = await requireOwner();
  const { linkedin } = await searchParams;
  const client = await createClient();
  const { data: articles, error } = await client.from('articles')
    .select('id,updated_at,article_heads(locale,article_revisions(title))')
    .eq('owner_id', owner.id).is('deleted_at', null).order('updated_at', { ascending: false });
  if (error) throw new Error('ARTICLES_READ_FAILED');
  return <main className="shell">
    <h1>Estúdio</h1>
    <nav><Link href="/studio/articles/new">Novo artigo</Link>{' · '}<Link href="/studio/metrics">Métricas</Link>{' · '}<Link href="/studio/settings">Configurações</Link>{' · '}<Link href="/studio/resume">Currículo</Link></nav>
    <h2>Artigos</h2>
    {articles?.length ? <ul>{articles.map((article) => {
      const head = article.article_heads.find((entry) => entry.locale === 'pt');
      const revision = head?.article_revisions as unknown as { title: string } | null;
      return <li key={article.id}><Link href={`/studio/articles/${article.id}`}>{revision?.title ?? 'Sem título'}</Link></li>;
    })}</ul> : <p>Você ainda não criou artigos.</p>}
    <LinkedInConnectionPanel owner={owner} notice={linkedin} />
  </main>;
}
