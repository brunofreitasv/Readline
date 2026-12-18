import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from '@/features/articles/studio-copy';
import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';

export default async function StudioPage() {
  const owner = await requireOwner();
  const interfaceLocale = await getInterfaceLocale();
  const labels = copy[interfaceLocale];
  const updatedDate = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), { dateStyle: 'short', timeZone: 'UTC' });
  const client = await createClient();
  const { data: articles, error } = await client.from('articles')
    .select('id,updated_at,source_locale,article_heads(locale,article_revisions(title)),article_working_drafts(title)')
    .eq('owner_id', owner.id).is('deleted_at', null).order('updated_at', { ascending: false });
  if (error) throw new Error('ARTICLES_READ_FAILED');
  return <main className="shell studio-main studio-index" id="studio-content" tabIndex={-1}>
    <div className="studio-index-heading">
      <h1>{labels.heading}</h1>
      <Link className="studio-button studio-button--primary" href="/studio/articles/new">{labels.create}</Link>
    </div>
    {articles?.length ? <ul className="studio-article-list" role="list">{articles.map((article) => {
      const head = article.article_heads.find((entry) => entry.locale === article.source_locale);
      const revision = head?.article_revisions as unknown as { title: string } | null;
      const working = article.article_working_drafts as unknown as { title: string } | { title: string }[] | null;
      const title = (Array.isArray(working) ? working[0]?.title : working?.title) || revision?.title;
      return <li key={article.id}>
        <Link href={`/studio/articles/${article.id}`} lang={title ? article.source_locale : undefined}>{title ?? labels.untitled}</Link>
        <time dateTime={article.updated_at}>{labels.updated} {updatedDate.format(new Date(article.updated_at))}</time>
      </li>;
    })}</ul> : <p className="studio-index-empty">{labels.empty}</p>}
  </main>;
}
