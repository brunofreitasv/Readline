import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import StudioPage from '@/app/studio/page';
import type { InterfaceLocale } from '@/features/interface-language/locale';
import { listStatus } from '@/features/articles/list-status';

const fixture = vi.hoisted(() => ({ locale: 'pt' as InterfaceLocale }));
vi.mock('@/features/interface-language/service', () => ({
  getInterfaceLocale: async () => fixture.locale,
}));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner-id' }) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc: async () => ({ data: [{
    id: 'article-id', source_locale: 'pt', updated_at: '2026-12-17T19:00:00Z', title: 'Artigo de teste',
    working: false, head_id: 'v4', live_id: 'v4', active_review_id: 'v4',
  }], error: null }) }),
}));

test.each([
  { locale: 'pt', heading: 'Artigos', action: 'Novo artigo', date: 'Atualizado em 17/12/2026' },
  { locale: 'en', heading: 'Articles', action: 'New article', date: 'Updated on 12/17/26' },
] as const)('renders the article index in $locale without relabeling the article', async ({ locale, heading, action, date }) => {
  fixture.locale = locale;
  const html = renderToStaticMarkup(await StudioPage({ searchParams: Promise.resolve({}) }));

  expect(html).toContain(`<h1>${heading}</h1>`);
  expect(html).toContain(`href="/studio/articles/new">${action}</a>`);
  expect(html).toContain(`>${date}</time>`);
  expect(html).toMatch(/<a (?=[^>]*lang="pt")(?=[^>]*href="\/studio\/articles\/article-id")[^>]*>Artigo de teste<\/a>/);
  expect(html).toContain(locale === 'pt' ? 'Em revisão' : 'In review');
  expect(html).toContain(locale === 'pt' ? 'Publicado' : 'Published');
});

test('distinguishes published content, working changes, and a current review', () => {
  expect(listStatus({ working: true, headId: 'v4', liveId: 'v4', activeReviewId: 'v4' }))
    .toEqual({ base: 'changed', reviewing: false });
  expect(listStatus({ working: false, headId: 'v5', liveId: 'v4', activeReviewId: 'v5' }))
    .toEqual({ base: 'changed', reviewing: true });
  expect(listStatus({ working: false, headId: 'v4', liveId: 'v4', activeReviewId: null }))
    .toEqual({ base: 'published', reviewing: false });
  expect(listStatus({ working: false, headId: null, liveId: null, activeReviewId: null }))
    .toEqual({ base: 'draft', reviewing: false });
});

test('filters by the visible status, not the publication state under an active review', async () => {
  fixture.locale = 'pt';
  const filtered = async (status: string | string[]) => renderToStaticMarkup(await StudioPage({ searchParams: Promise.resolve({ status }) }));
  const reviewing = await filtered('reviewing');
  expect(reviewing).toContain('data-status="reviewing"');
  expect(reviewing).toContain('Artigo de teste');
  expect(reviewing).toContain('Em revisão (1)');
  expect(reviewing).toContain('Publicados (0)');
  expect(await filtered('published')).toContain('Nenhum artigo nesta situação.');
  expect(await filtered('published')).not.toContain('Artigo de teste');
  expect(await filtered(['published', 'draft'])).toContain('Artigo de teste');
});
