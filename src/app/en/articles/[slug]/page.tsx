import { publishedArticleMetadata, renderPublishedArticle } from '@/features/blog/article-page';

type Props = { params: Promise<{ slug: string }> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  return publishedArticleMetadata('en', (await params).slug);
}

export default async function Article({ params }: Props) {
  return renderPublishedArticle('en', (await params).slug);
}
