import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { renderPublishedArticle } from '@/features/blog/article-page';
import Blog, { generateMetadata } from '@/app/[locale]/blog/page';
import Resume from '@/app/[locale]/resume/page';
import { PublicShell } from '@/features/blog/public-shell';

const fixture = vi.hoisted(() => ({
  locale: 'pt' as 'pt' | 'en',
  profile: { site_title: 'Example', browser_title: 'Example', footer_text: 'Crédito escrito em português.' },
  article: {
    id: 'a-1', articleId: 'a-1', revisionId: 'r-1', locale: 'pt', title: 'Paralelismo seguro',
    body: 'Conteúdo original.', slug: 'paralelismo', tags: ['engenharia'], createdAt: '2026-06-23T00:00:00.000Z',
    editionKind: 'legacy', sourceRevisionId: null,
  },
  resume: {
    canonicalOnly: true, sourceLocale: 'en', publishedAt: '2026-12-01T00:00:00.000Z',
    content: { en: { summary: 'Engineer building systems.', experience: [{ role: 'Engineer', organization: 'Example',
      start: '2025-10', highlights: [] }], education: [], skills: [] } },
  },
}));
vi.mock('@/features/interface-language/service', () => ({ getInterfaceLocale: async () => fixture.locale }));
vi.mock('@/features/settings/service', () => ({ getPublicSiteProfile: async () => fixture.profile }));
vi.mock('@/features/resume/service', () => ({ getPublicResumeRelease: async () => fixture.resume }));
vi.mock('@/features/blog/queries', () => ({
  getPublished: async () => fixture.article,
  getPublicEditionStatus: async () => ({ original: null, ambiguous: false }),
  readBlogArchive: async () => ({ ok: true, topics: ['engenharia'], items: [{
    id: 'a-1', locale: 'pt', slug: 'paralelismo', title: 'Paralelismo seguro', summary: 'Conteúdo original.',
    published_at: '2026-06-23T00:00:00.000Z', tags: ['engenharia'],
  }], hasMore: true }),
}));

const props = { params: Promise.resolve({ locale: 'pt' }), searchParams: Promise.resolve({}) };

describe('public interface locale', () => {
  it('localizes the common shell and archive but preserves Portuguese content and canonical URLs', async () => {
    fixture.locale = 'en';
    const page = await Blog(props);
    const html = renderToStaticMarkup(await PublicShell(page.props));
    expect(html).toContain('lang="en-US"');
    expect(html).toContain('Main navigation');
    expect(html).toContain('Search articles');
    expect(html).toContain('Jun 23');
    expect(html).toMatch(/href="\/pt\/artigos\/paralelismo"[^>]*>Paralelismo seguro/);
    expect(html).toContain('lang="pt-BR" href="/pt/artigos/paralelismo"');
    expect(html).toContain('Crédito escrito em português.');
    expect(html).toContain('href="/pt/rss.xml"');
    expect(html).not.toContain('Original ·');
    expect(await generateMetadata(props)).toMatchObject({
      title: { absolute: 'Articles · Example' }, alternates: { canonical: expect.stringMatching(/\/pt\/blog$/) },
    });
  });

  it('keeps the English résumé and Portuguese interface distinct', async () => {
    fixture.locale = 'pt';
    const page = await Resume(props);
    const html = renderToStaticMarkup(await PublicShell(page.props));
    expect(html).toContain('<h1>Currículo</h1>');
    expect(html).toContain('lang="en-US"><div class="resume-content">');
    expect(html).toContain('Engineer building systems.');
    expect(html).toContain('>Experiência</h2>');
    expect(html).toContain(' – Atual');
    expect(html).not.toContain('>Present');
  });

  it('formats public article dates in the interface locale without changing the article language', async () => {
    fixture.locale = 'en';
    const page = await renderPublishedArticle('pt', fixture.article.slug);
    const html = renderToStaticMarkup(await PublicShell(page.props));
    expect(html).toContain('portfolio-article" lang="pt-BR"');
    expect(html).toContain('>June 23, 2026</time>');
    expect(html).toContain('Conteúdo original.');
  });
});
