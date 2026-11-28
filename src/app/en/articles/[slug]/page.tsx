import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPublished, getPublishedTranslation } from '@/features/blog/queries';
import { articleMetadata } from '@/features/blog/metadata';
import { BlogHeader } from '@/features/blog/header';
import { renderMarkdown } from '@/lib/markdown';
import '../../../portfolio.css';

export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params; const revision = await getPublished('en', slug);
  return revision ? articleMetadata(revision, await getPublishedTranslation(revision.articleId, 'pt')) : {};
}
export default async function EnglishArticle({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params; const article = await getPublished('en', slug); if (!article) notFound();
  return <main className="shell"><BlogHeader locale="en" article={article} /><article className="prose"><p className="eyebrow">{new Date(article.createdAt).toLocaleDateString('en-US')}</p><h1>{article.title}</h1><div className="tags">{article.tags.map((tag) => <Link key={tag} href={`/en?tag=${encodeURIComponent(tag)}`}>#{tag}</Link>)}</div><div className="markdown" dangerouslySetInnerHTML={{ __html: await renderMarkdown(article.body) }} /></article></main>;
}
