import { useInterfaceLocale } from '@/features/interface-language/provider';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import type { ReviewFinding } from './review-actions';
import { copy } from './review-copy';
import { safeEvidenceUrl } from './review';

export function EvidenceList({ finding }: { finding: Pick<ReviewFinding, 'evidence'> }) {
  const interfaceLocale = useInterfaceLocale();
  const labels = copy[interfaceLocale];
  return finding.evidence?.length > 0 && <ul className="studio-sources">{finding.evidence.map((source) => {
    const url = safeEvidenceUrl(source.url);
    return url && <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{source.title}</a>
      <p className="studio-meta">{source.provenance === 'tavily_snippet' ? labels.snippet : labels.historicalSource}
        {' · '}<time dateTime={source.consultedAt}>{new Date(source.consultedAt).toLocaleDateString(interfaceLanguageTag(interfaceLocale), { timeZone: 'America/Sao_Paulo' })}</time>
        {source.relation && ' · ' + labels[source.relation]}</p>
      {source.excerpt && <blockquote>{source.excerpt}</blockquote>}
    </li>;
  })}</ul>;
}
