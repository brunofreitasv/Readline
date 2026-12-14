import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPublished, getPublishedTranslation } from '@/features/blog/queries';
import { articleMetadata, languageTag } from '@/features/blog/metadata';
import { legacyArchiveHref } from '@/features/blog/archive-params';
import { PublicShell } from '@/features/blog/public-shell';
import { renderMarkdown } from '@/lib/markdown';

type Props = { params: Promise<{ slug: string }> };
const locale = 'pt';
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const revision = await getPublished(locale, slug);
  return revision ? articleMetadata(revision, await getPublishedTranslation(revision.articleId, 'en')) : {};
}

export default async function Article({ params }: Props) {
  const { slug } = await params;
  const article = await getPublished(locale, slug);
  if (!article) notFound();
  const body = await renderMarkdown(article.body);
  return <PublicShell locale={locale} section="blog" article={article}>
    <article className="portfolio-reading portfolio-article">
      <header>
        <time className="portfolio-date" dateTime={article.createdAt}>
          {new Date(article.createdAt).toLocaleDateString(languageTag(locale), { dateStyle: 'long', timeZone: 'UTC' })}
        </time>
        <h1>{article.title}</h1>
        {!!article.tags.length && <ul className="portfolio-tags">
          {article.tags.map((tag, index) => <li key={index}><Link href={legacyArchiveHref(locale, tag)}>{tag}</Link></li>)}
        </ul>}
      </header>
      <div className="markdown" dangerouslySetInnerHTML={{ __html: body }} />
    </article>
  </PublicShell>;
}
