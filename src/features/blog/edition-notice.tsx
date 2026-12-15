import type { Locale } from '@/features/articles/types';
import { isHistoricalEdition, type PublishedArticle } from './edition';
import { localePath } from './metadata';

export function EditionNotice({ article, original, ambiguous }: {
  article: PublishedArticle; original: { locale: Locale; slug: string } | null; ambiguous: boolean;
}) {
  if (ambiguous) return <p className="portfolio-date" lang="pt-BR">Identificação da edição original indisponível.</p>;
  if (!isHistoricalEdition(article)) return null;
  return <p className="portfolio-date" lang="pt-BR">
    Tradução histórica.{article.editionKind === 'ai_translation' && ' Traduzida por IA.'}{' '}
    {original ? <a href={localePath(original.locale, original.slug)}>Ler o original</a>
      : <span>O original não está disponível.</span>}
  </p>;
}
