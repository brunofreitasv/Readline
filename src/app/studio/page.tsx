import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from '@/features/articles/studio-copy';
import { listStatus } from '@/features/articles/list-status';
import Link from 'next/link';
import { requireOwner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';

type ArticleIndexRow = { id: string; updated_at: string; source_locale: 'pt' | 'en'; title: string | null;
  working: boolean; head_id: string | null; live_id: string | null; active_review_id: string | null };

type ArchivedRow = Pick<ArticleIndexRow, 'id' | 'updated_at' | 'source_locale' | 'title'> & { intent: 'archive' | 'delete' };

const statuses = ['all', 'draft', 'reviewing', 'changed', 'published', 'archived'] as const;

export default async function StudioPage({ searchParams }: { searchParams: Promise<{ status?: string | string[] }> }) {
  await requireOwner();
  const interfaceLocale = await getInterfaceLocale();
  const labels = copy[interfaceLocale];
  const updatedDate = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), { dateStyle: 'short', timeZone: 'UTC' });
  const client = await createClient();
  const [{ data: articles, error }, { data: archivedArticles, error: archiveError }] = await Promise.all([
    client.rpc('owner_studio_article_index'), client.rpc('owner_studio_archived_index'),
  ]);
  if (error || archiveError) throw new Error('ARTICLES_READ_FAILED');
  const { status } = await searchParams;
  const activeStatus = statuses.find(value => value === status) ?? 'all';
  const badge = { draft: labels.statusDraft, published: labels.statusPublished, changed: labels.statusChanged,
    reviewing: labels.statusReviewing, archived: labels.statusArchived };
  const filter = { ...badge, all: labels.filterAll, draft: labels.filterDrafts, published: labels.filterPublished, archived: labels.filterArchived };
  const rows = ((articles ?? []) as ArticleIndexRow[]).map(article => {
    const state = listStatus({ working: article.working, headId: article.head_id, liveId: article.live_id, activeReviewId: article.active_review_id });
    return { article, state, status: state.reviewing ? 'reviewing' as const : state.base };
  });
  const archived = (archivedArticles ?? []) as ArchivedRow[];
  const counts = { all: rows.length, draft: 0, reviewing: 0, changed: 0, published: 0, archived: archived.length };
  rows.forEach(row => { counts[row.status]++; });
  const visible = activeStatus === 'archived'
    ? archived.map(article => ({ article, status: 'archived' as const, state: null }))
    : activeStatus === 'all' ? rows : rows.filter(row => row.status === activeStatus);
  const hasArticles = rows.length > 0 || archived.length > 0;
  return <main className="shell studio-main studio-index" id="studio-content" tabIndex={-1}>
    <div className="studio-index-heading">
      <h1>{labels.heading}</h1>
      <Link className="studio-button studio-button--primary" href="/studio/articles/new">{labels.create}</Link>
    </div>
    {hasArticles && <nav className="studio-article-filters" aria-label={labels.statusFilter}>
      {statuses.map(status => <Link key={status}
        className={status === activeStatus ? 'studio-button studio-button--primary' : 'studio-button'}
        aria-current={status === activeStatus ? 'page' : undefined}
        href={status === 'all' ? '/studio' : `/studio?status=${status}`} scroll={false}>
        {filter[status]} ({counts[status]})
      </Link>)}
    </nav>}
    {visible.length > 0 ? <ul className="studio-article-list" role="list">{visible.map(({ article, state, status }) =>
      <li key={article.id}>
        <div className="studio-article-title-row">
          <Link href={`/studio/articles/${article.id}`} lang={article.title ? article.source_locale : undefined}>{article.title ?? labels.untitled}</Link>
          <span className="studio-article-states">
            <span className="studio-article-state" data-status={status}>{'intent' in article && article.intent === 'delete' ? labels.statusDeletionPending : badge[status]}</span>
            {state?.reviewing && <span className="studio-article-state-secondary">{badge[state.base]}</span>}
          </span>
        </div>
        {'intent' in article && article.intent === 'archive' && <Link className="studio-button" href={`/studio/articles/${article.id}`}>
          {labels.manageArchived}
        </Link>}
        <time dateTime={article.updated_at}>{labels.updated} {updatedDate.format(new Date(article.updated_at))}</time>
      </li>
    )}</ul> : <p className="studio-index-empty">{hasArticles ? labels.emptyFilter : labels.empty}</p>}
  </main>;
}
