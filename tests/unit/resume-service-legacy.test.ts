import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ResumeContent } from '@/features/resume/resume-content';
import { resumeCommandSchema, localizedPublishSchema } from '@/features/resume/schema';
import { getPublicResumeRelease, getResumeStudio } from '@/features/resume/service';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), maybeSingle: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    rpc: mock.rpc,
    from: () => ({ select: () => ({ eq: () => ({ is: () => ({ maybeSingle: mock.maybeSingle }) }) }) }),
  }),
}));

const pt = {
  summary: 'Currículo histórico', experience: [], skills: [],
  education: [{ qualification: 'Graduação', institution: 'Faculdade', start: '', end: '2021-07' }],
};
const en = { ...pt, summary: 'Historic résumé' };
const publishedAt = '2026-12-01T00:00:00Z';

test('Studio preserves exact draft bytes and exposes only publication metadata, not historical payloads', async () => {
  const snapshot = {
    content: pt, sourceLocale: 'pt', revision: 4,
    release: { canonicalOnly: false, sourceLocale: 'pt', publishedAt, withdrawnAt: null, revision: 3, content: { pt, en } },
    legacyDrafts: { pt, en },
    history: [{ id: '00000000-0000-4000-8000-000000000001', locale: 'en', content: en, createdAt: publishedAt }],
  };
  mock.rpc.mockResolvedValueOnce({ data: snapshot, error: null });
  const release = { canonicalOnly: false, sourceLocale: 'pt', publishedAt, withdrawnAt: null, revision: 3 };
  expect(await getResumeStudio()).toEqual({
    content: pt, sourceLocale: 'pt', revision: 4, release,
  });
  expect(snapshot.legacyDrafts).toEqual({ pt, en });
});

test('public reader renders both historic and single-language release snapshots without a blank date', async () => {
  for (const canonicalOnly of [false, true]) {
    const content = canonicalOnly ? { pt } : { pt, en };
    mock.maybeSingle.mockResolvedValueOnce({ error: null, data: {
      content, source_locale: 'pt', canonical_only: canonicalOnly, published_at: publishedAt,
    } });
    const result = await getPublicResumeRelease();
    expect(result).toEqual({ content, sourceLocale: 'pt', canonicalOnly, publishedAt });
    const rendered = renderToStaticMarkup(createElement(ResumeContent, { locale: 'pt', content: result!.content.pt! }));
    expect(rendered).toContain('dateTime="2021-07"');
    expect(rendered).not.toContain('dateTime=""');
    expect(rendered).not.toContain(' – ');
  }
});

test('a blank optional start is preserved on new save and publish validation without relaxing real dates', () => {
  const command = { action: 'save', revision: 8, content: pt };
  expect(resumeCommandSchema.parse(command)).toEqual(command);
  expect(localizedPublishSchema.parse(pt)).toEqual(pt);
  for (const start of ['2022-01', '2021-15']) {
    expect(localizedPublishSchema.safeParse({
      ...pt, education: [{ ...pt.education[0], start }],
    }).success).toBe(false);
  }
  expect(localizedPublishSchema.safeParse({
    ...pt, education: [{ ...pt.education[0], end: '' }],
  }).success).toBe(false);
});
