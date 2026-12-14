import Link from 'next/link';
import type { Locale } from '@/features/articles/types';
import { archiveHref, type ArchiveKind, type ArchiveParams } from './archive-params';
import { languageTag, localePath } from './metadata';
import type { PublicationSummary } from './queries';

export function PublicationDate({ locale, item, full = false }: { locale: Locale; item: PublicationSummary; full?: boolean }) {
  const value = new Date(item.published_at);
  return <time className="portfolio-date" dateTime={item.published_at}>
    {value.toLocaleDateString(languageTag(locale), { day: 'numeric', month: 'short', year: full ? 'numeric' : undefined, timeZone: 'UTC' })}
  </time>;
}

export function ArchiveRows({ locale, items, grouped = false }: { locale: Locale; items: PublicationSummary[]; grouped?: boolean }) {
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
            {category && <p className="portfolio-label">{category}</p>}
            <Link className="portfolio-row-title" href={localePath(locale, item.slug)}>{item.title}</Link>
            {grouped && item.tags.length > 1 && <ul className="portfolio-tags">
              {item.tags.filter((tag) => tag !== category).map((tag, index) => <li key={index}>{tag}</li>)}
            </ul>}
          </div>
          <PublicationDate locale={locale} item={item} />
        </li>;
      })}
    </ul>
  </div>);
}

export function ProjectCards({ locale, items }: { locale: Locale; items: PublicationSummary[] }) {
  return <ul className="portfolio-projects">
    {items.map((item) => <li key={item.id}>
      <div>
        <h2><Link href={localePath(locale, item.slug)}>{item.title}</Link></h2>
        {item.summary && <p>{item.summary}</p>}
      </div>
      <PublicationDate locale={locale} item={item} full />
    </li>)}
  </ul>;
}

export function ArchivePagination({ locale, kind, params, hasMore }: {
  locale: Locale; kind: ArchiveKind; params: ArchiveParams; hasMore: boolean;
}) {
  const pt = locale === 'pt';
  if (!hasMore && params.page === 1) return null;
  return <nav className="portfolio-pagination" aria-label={pt ? 'Paginação' : 'Pagination'}>
    {params.page > 1 && <Link href={archiveHref(locale, kind, { ...params, page: params.page - 1 })} rel="prev">{pt ? 'Anterior' : 'Previous'}</Link>}
    <span aria-current="page">{pt ? 'Página' : 'Page'} {params.page}</span>
    {hasMore && <Link href={archiveHref(locale, kind, { ...params, page: params.page + 1 })} rel="next">{pt ? 'Próxima' : 'Next'}</Link>}
  </nav>;
}
