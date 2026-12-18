import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import StudioPage from '@/app/studio/page';
import type { InterfaceLocale } from '@/features/interface-language/locale';

const fixture = vi.hoisted(() => ({ locale: 'pt' as InterfaceLocale }));
vi.mock('@/features/interface-language/service', () => ({
  getInterfaceLocale: async () => fixture.locale,
}));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner-id' }) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ from: () => ({ select: () => ({ eq: () => ({ is: () => ({
    order: async () => ({ data: [{
      id: 'article-id', source_locale: 'pt', updated_at: '2026-12-17T19:00:00Z',
      article_heads: [{ locale: 'pt', article_revisions: { title: 'Artigo de teste' } }],
    }], error: null }),
  }) }) }) }) }),
}));

test.each([
  { locale: 'pt', heading: 'Artigos', action: 'Novo artigo', date: 'Atualizado em 17/12/2026' },
  { locale: 'en', heading: 'Articles', action: 'New article', date: 'Updated on 12/17/26' },
] as const)('renders the article index in $locale without relabeling the article', async ({ locale, heading, action, date }) => {
  fixture.locale = locale;
  const html = renderToStaticMarkup(await StudioPage());

  expect(html).toContain(`<h1>${heading}</h1>`);
  expect(html).toContain(`href="/studio/articles/new">${action}</a>`);
  expect(html).toContain(`>${date}</time>`);
  expect(html).toMatch(/<a (?=[^>]*lang="pt")(?=[^>]*href="\/studio\/articles\/article-id")[^>]*>Artigo de teste<\/a>/);
});
