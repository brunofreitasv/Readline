import Link from 'next/link';
import { archiveHref, type ArchiveKind, type ArchiveParams } from './archive-params';
import { languageTag, localePath } from './metadata';
import type { PublicationSummary } from './queries';

export function PublicationDate({ item, full = false }: { item: PublicationSummary; full?: boolean }) {
  const value = new Date(item.published_at);
  return <time className="portfolio-date" dateTime={item.published_at}>
    {value.toLocaleDateString("pt-BR", { day: 'numeric', month: 'short', year: full ? 'numeric' : undefined, timeZone: 'UTC' })}
  </time>;
}

export function ArchiveRows({ items, grouped = false }: { items: PublicationSummary[]; grouped?: boolean }) {
  const groups = new Map<string, PublicationSummary[]>();
  for (const item of items) {
    const key = grouped ? String(new Date(item.published_at).getUTCFullYear()) : '';
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].map(([year, group]) => <div className={grouped ? "portfolio-archive-group" : "portfolio-latest"} key={year}>
    {year && <h2>{year}</h2>}
    <ul className="portfolio-rows">
      {group.map((item) => {
        const category = item.tags.find((tag) => tag.trim());
        return <li key={item.id}>
          <div>
            {category && <p className="portfolio-label" lang={languageTag(item.locale)}>{category}</p>}
            <Link className="portfolio-row-title" lang={languageTag(item.locale)} href={localePath(item.locale, item.slug)}>{item.title}</Link>
            {grouped && item.tags.length > 1 && <ul className="portfolio-tags" lang={languageTag(item.locale)}>
              {item.tags.filter((tag) => tag !== category).map((tag, index) => <li key={index}>{tag}</li>)}
            </ul>}
          </div>
          <PublicationDate item={item} />
        </li>;
      })}
    </ul>
  </div>);
}

export function ProjectCards({ items }: { items: PublicationSummary[] }) {
  return <ul className="portfolio-projects">
    {items.map((item) => <li key={item.id}>
      <div>
        <h2><Link lang={languageTag(item.locale)} href={localePath(item.locale, item.slug)}>{item.title}</Link></h2>
        {item.summary && <p lang={languageTag(item.locale)}>{item.summary}</p>}
      </div>
      <PublicationDate item={item} full />
    </li>)}
  </ul>;
}

export function ArchivePagination({ kind, params, hasMore }: {
  kind: ArchiveKind; params: ArchiveParams; hasMore: boolean;
}) {
  if (!hasMore && params.page === 1) return null;
  return <nav className="portfolio-pagination" aria-label="Paginação">
    {params.page > 1 && <Link href={archiveHref(kind, { ...params, page: params.page - 1 })} rel="prev">Anterior</Link>}
    <span aria-current="page">Página {params.page}</span>
    {hasMore && <Link href={archiveHref(kind, { ...params, page: params.page + 1 })} rel="next">Próxima</Link>}
  </nav>;
}

export function ArchiveFilters({ kind, filters, topics }: { kind: ArchiveKind; filters: ArchiveParams; topics: string[] }) {
  const tags = new Set(topics);
  if (filters.tag) tags.add(filters.tag);
  const label = kind === 'blog' ? 'Buscar artigos' : 'Buscar projetos';
  return <form className="portfolio-filter" action={archiveHref(kind, { query:'', tag:'', page:1 })} method="get" role="search" aria-label={label}>
    <label>{label}<input name="q" type="search" defaultValue={filters.query} maxLength={100} /></label>
    <label>Assunto
      <select name="tag" defaultValue={filters.tag}>
        <option value="">Todos os assuntos</option>
        {[...tags].map((tag) => <option key={tag} value={tag}>{tag}</option>)}
      </select>
    </label>
    <button>Buscar</button>
  </form>;
}
