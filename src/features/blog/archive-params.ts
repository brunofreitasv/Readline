export const ARCHIVE_PAGE_SIZE = 24;
const MAX_PAGE = Math.floor(2_147_483_647 / ARCHIVE_PAGE_SIZE);
const projectTags = new Set(['projeto', 'projetos', 'project', 'projects', 'portfolio']);

export type ArchiveKind = 'blog' | 'projects';
export type ArchiveParams = { query: string; tag: string; page: number };
export type PublicSearchParams = Record<string, string | string[] | undefined>;

export function archiveParams(input: PublicSearchParams): ArchiveParams {
  const page = typeof input.page === 'string' && /^[1-9]\d*$/.test(input.page) ? Number(input.page) : 1;
  return {
    query: typeof input.q === 'string' ? [...input.q.trim()].slice(0, 100).join('') : '',
    tag: typeof input.tag === 'string' && input.tag.trim() ? input.tag : '',
    page: page <= MAX_PAGE ? page : 1,
  };
}

export function canonicalSectionHref(path: string, input: PublicSearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) for (const item of value) params.append(key, item);
    else if (typeof value === 'string') params.set(key, value);
  }
  return path + (params.size ? '?' + params.toString() : '');
}

export function archiveHref(kind: ArchiveKind, { query, tag, page }: ArchiveParams): string {
  return canonicalSectionHref('/pt/' + kind, { q: query || undefined, tag: tag || undefined, page: page > 1 ? String(page) : undefined });
}

export function legacyArchiveHref(tag: string, rest: PublicSearchParams = {}): string {
  if (!tag.trim()) return canonicalSectionHref('/pt', rest);
  if (projectTags.has(tag.trim().toLowerCase())) return canonicalSectionHref('/pt/projects', rest);
  return canonicalSectionHref('/pt/blog', {...rest, tag});
}
