import { describe, expect, it } from 'vitest';
import { archiveHref, archiveParams, legacyArchiveHref } from '@/features/blog/archive-params';
import { publicSectionPath } from '@/features/blog/metadata';
import { draftSchema, publishSchema } from '@/features/resume/schema';

describe('redesign route inputs', () => {
  it('keeps ordinary bookmarks scoped to Blog and takes project tags to Projects', () => {
    expect(legacyArchiveHref('pt', ' Projeto ')).toBe('/pt/projects');
    expect(legacyArchiveHref('en', 'C++')).toBe('/en/blog?tag=C%2B%2B');
    expect(legacyArchiveHref('pt', '  ')).toBe('/pt');
    expect(publicSectionPath('en', 'resume')).toBe('/en/resume');
  });
  it('bounds search and page and uses the same query in pagination', () => {
    expect(archiveParams({ q: 'x'.repeat(120), page: '2e50' })).toEqual({ query: 'x'.repeat(100), tag: '', page: 1 });
    const params = archiveParams({ q: '100%', tag: 'SQL', page: '2' });
    expect(archiveHref('pt', 'blog', params)).toBe('/pt/blog?q=100%25&tag=SQL&page=2');
  });
});

describe('résumé publish validation', () => {
  const empty = { summary: '', experience: [], education: [], skills: [] };
  it('saves an incomplete pair but requires both summaries for publishing', () => {
    const pair = { pt: { ...empty, summary: 'Autora' }, en: empty };
    expect(draftSchema.safeParse(pair).success).toBe(true);
    expect(publishSchema.safeParse(pair).success).toBe(false);
    expect(publishSchema.safeParse({ ...pair, en: { ...empty, summary: 'Author' } }).success).toBe(true);
  });
  it('saves half-filled entries and keeps them out of a published pair', () => {
    const pt = { ...empty, summary: 'Autora',
      experience: [{ role: 'Dev', organization: '', start: '', highlights: [] }],
      education: [{ qualification: '', institution: 'Universidade' }],
      skills: [{ label: 'Linguagens', skills: [] }],
    };
    const pair = { pt, en: { ...empty, summary: 'Author' } };
    expect(draftSchema.safeParse(pair).success).toBe(true);
    expect(publishSchema.safeParse(pair).success).toBe(false);
  });
  it('rejects inverted dates and overlong plain-text content', () => {
    const pt = { ...empty, experience: [{ role: 'Dev', organization: 'A', start: '2024-02', end: '2024-01', highlights: [] }] };
    expect(draftSchema.safeParse({ pt, en: empty }).success).toBe(false);
    expect(draftSchema.safeParse({ pt: empty, en: { ...empty, summary: 'a'.repeat(1201) } }).success).toBe(false);
  });
});
