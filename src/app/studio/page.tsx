import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from '@/features/articles/studio-copy';
import { listStatus } from '@/features/articles/list-status';
import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';

type ArticleIndexRow = { id: string; updated_at: string; source_locale: 'pt' | 'en'; title: string | null;
  working: boolean; head_id: string | null; live_id: string | null; active_review_id: string | null };

export default async function StudioPage() {
  await requireOwner();
  const interfaceLocale = await getInterfaceLocale();
  const labels = copy[interfaceLocale];
  const updatedDate = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), { dateStyle: 'short', timeZone: 'UTC' });
  const client = await createClient();
  const { data: articles, error } = await client.rpc('owner_studio_article_index');
  if (error) throw new Error('ARTICLES_READ_FAILED');
  return <main className="shell studio-main studio-index" id="studio-content" tabIndex={-1}>
    <div className="studio-index-heading">
      <h1>{labels.heading}</h1>
      <Link className="studio-button studio-button--primary" href="/studio/articles/new">{labels.create}</Link>
    </div>
    {articles?.length ? <ul className="studio-article-list" role="list">{(articles as ArticleIndexRow[]).map((article) => {
      const state = listStatus({ working: article.working, headId: article.head_id, liveId: article.live_id, activeReviewId: article.active_review_id });
      const base = state.base === 'draft' ? labels.statusDraft : state.base === 'published' ? labels.statusPublished : labels.statusChanged;
      return <li key={article.id}>
        <div className="studio-article-title-row">
          <Link href={`/studio/articles/${article.id}`} lang={article.title ? article.source_locale : undefined}>{article.title ?? labels.untitled}</Link>
          <span className="studio-article-state">{state.reviewing ? labels.statusReviewing : base}</span>
          {state.reviewing && <span className="studio-article-state-secondary">{base}</span>}
        </div>
        <time dateTime={article.updated_at}>{labels.updated} {updatedDate.format(new Date(article.updated_at))}</time>
      </li>;
    })}</ul> : <p className="studio-index-empty">{labels.empty}</p>}
  </main>;
}
