import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import { LinkedInConnectionPanel } from '@/features/channels/linkedin/panel';

const updatedDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });

export default async function StudioPage({ searchParams }: { searchParams: Promise<{ linkedin?: string | string[] }> }) {
  const owner = await requireOwner();
  const { linkedin } = await searchParams;
  const client = await createClient();
  const { data: articles, error } = await client.from('articles')
    .select('id,updated_at,source_locale,article_heads(locale,article_revisions(title))')
    .eq('owner_id', owner.id).is('deleted_at', null).order('updated_at', { ascending: false });
  if (error) throw new Error('ARTICLES_READ_FAILED');
  return <main className="shell studio-main studio-index" id="studio-content" tabIndex={-1}>
    <div className="studio-index-heading">
      <h1>Artigos</h1>
      <Link className="studio-button studio-button--primary" href="/studio/articles/new">Novo artigo</Link>
    </div>
    {articles?.length ? <ul className="studio-article-list" role="list">{articles.map((article) => {
      const head = article.article_heads.find((entry) => entry.locale === article.source_locale);
      const revision = head?.article_revisions as unknown as { title: string } | null;
      return <li key={article.id}>
        <Link href={`/studio/articles/${article.id}`}>{revision?.title ?? 'Sem título'}</Link>
        <time dateTime={article.updated_at}>Atualizado em {updatedDate.format(new Date(article.updated_at))}</time>
      </li>;
    })}</ul> : <p className="studio-index-empty">Você ainda não criou artigos.</p>}
    <LinkedInConnectionPanel owner={owner} notice={linkedin} />
  </main>;
}
