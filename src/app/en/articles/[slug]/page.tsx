import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPublished, getPublishedTranslation } from '@/features/blog/queries';
import { editionRelation } from '@/features/blog/edition';
import { EditionNotice } from '@/features/blog/edition-notice';
import { articleMetadata, languageTag } from '@/features/blog/metadata';
import { legacyArchiveHref } from '@/features/blog/archive-params';
import { PublicShell } from '@/features/blog/public-shell';
import { renderMarkdown } from '@/lib/markdown';

type Props = { params: Promise<{ slug: string }> };
const locale = 'en';
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const revision = await getPublished(locale, slug);
  if (!revision) return {};
  const counterpart = await getPublishedTranslation(revision.articleId, 'pt');
  return articleMetadata(revision, editionRelation(revision, counterpart) === 'current' ? counterpart : null);
}

export default async function Article({ params }: Props) {
  const { slug } = await params;
  const article = await getPublished(locale, slug);
  if (!article) notFound();
  const [body, counterpart] = await Promise.all([renderMarkdown(article.body), getPublishedTranslation(article.articleId, 'pt')]);
  return <PublicShell locale={locale} section="blog" article={article}>
    <article className="portfolio-reading portfolio-article">
      <header>
        <time className="portfolio-date" dateTime={article.createdAt}>
          {new Date(article.createdAt).toLocaleDateString(languageTag(locale), { dateStyle: 'long', timeZone: 'UTC' })}
        </time>
        <h1>{article.title}</h1>
        <EditionNotice article={article} counterpart={counterpart} />
        {!!article.tags.length && <ul className="portfolio-tags">
          {article.tags.map((tag, index) => <li key={index}><Link href={legacyArchiveHref(locale, tag)}>{tag}</Link></li>)}
        </ul>}
      </header>
      <div className="markdown" dangerouslySetInnerHTML={{ __html: body }} />
    </article>
  </PublicShell>;
}
