import { publishedArticleMetadata, renderPublishedArticle } from '@/features/blog/article-page';

type Props = { params: Promise<{ slug: string }> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  return publishedArticleMetadata('pt', (await params).slug);
}

export default async function Article({ params }: Props) {
  return renderPublishedArticle('pt', (await params).slug);
}
