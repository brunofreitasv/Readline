import type { Locale } from '@/features/articles/types';

export const ARCHIVE_PAGE_SIZE = 24;
const MAX_PAGE = Math.floor(2_147_483_647 / ARCHIVE_PAGE_SIZE);
const projectTags = new Set(['projeto', 'projetos', 'project', 'projects', 'portfolio']);

export type ArchiveKind = 'blog' | 'projects';
export type ArchiveParams = { query: string; tag: string; page: number };
type SearchParams = Record<string, string | string[] | undefined>;

export function archiveParams(input: SearchParams): ArchiveParams {
  const page = typeof input.page === 'string' && /^[1-9]\d*$/.test(input.page) ? Number(input.page) : 1;
  return {
    query: typeof input.q === 'string' ? [...input.q.trim()].slice(0, 100).join('') : '',
    tag: typeof input.tag === 'string' && input.tag.trim() ? input.tag : '',
    page: page <= MAX_PAGE ? page : 1,
  };
}

export function archiveHref(locale: Locale, kind: ArchiveKind, { query, tag, page }: ArchiveParams): string {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (tag) params.set('tag', tag);
  if (page > 1) params.set('page', String(page));
  return `/${locale}/${kind}${params.size ? '?' + params.toString() : ''}`;
}

export function legacyArchiveHref(locale: Locale, tag: string): string {
  if (!tag.trim()) return `/${locale}`;
  if (projectTags.has(tag.trim().toLowerCase())) return `/${locale}/projects`;
  return archiveHref(locale, 'blog', { query: '', tag, page: 1 });
}
