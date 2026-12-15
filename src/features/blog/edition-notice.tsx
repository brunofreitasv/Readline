import { editionRelation, type PublishedArticle } from './edition';
import { localePath } from './metadata';

export function EditionNotice({ article, counterpart }: { article: PublishedArticle; counterpart: PublishedArticle | null }) {
  if (!article.sourceRevisionId) return null;
  const portuguese = article.locale === 'pt';
  const relation = editionRelation(article, counterpart);
  const original = counterpart && !counterpart.sourceRevisionId ? counterpart : null;
  return <p className="portfolio-date">
    {article.editionKind === 'ai_translation' && <span>{portuguese ? 'Traduzido por IA.' : 'AI-translated.'}{' '}</span>}
    {relation === 'stale' && <span>{portuguese ? 'Esta edição está desatualizada.' : 'This edition is out of date.'}{' '}</span>}
    {original ? <a href={localePath(original.locale, original.slug)}>{portuguese ? 'Ler o original' : 'Read the original'}</a>
      : <span>{portuguese ? 'O original não está disponível.' : 'The original is unavailable.'}</span>}
  </p>;
}
