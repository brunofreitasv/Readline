import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PublicShell, SocialLinks } from '@/features/blog/public-shell';
import { getPublicSiteProfile } from '@/features/settings/service';
import { getPublicResumeRelease } from '@/features/resume/service';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: string }) =>
    createElement('a', { href, 'data-client-navigation': true }, children),
}));
vi.mock('@/features/blog/header', () => ({ BlogHeader: () => null }));
const settings = vi.hoisted(() => ({ footer_text: null as string | null, site_title: 'Fixture' }));
vi.mock('@/features/settings/service', () => ({
  getPublicSiteProfile: async () => ({ ...settings, identity_source_locale: null }),
}));
vi.mock('@/features/resume/service', () => ({ getPublicResumeRelease: vi.fn() }));

describe('résumé footer document navigation', () => {
  it('uses the saved text, escapes it, and hides empty text without hiding links', async () => {
    settings.footer_text = '<b>Custom footer</b>';
    const custom = renderToStaticMarkup(await PublicShell({ children: null, section: 'home' }));
    expect(custom).toContain('&lt;b&gt;Custom footer&lt;/b&gt;');
    expect(custom).not.toContain('Escrito por Fixture');
    settings.footer_text = '';
    const blank = renderToStaticMarkup(await PublicShell({ children: null, section: 'home' }));
    expect(blank).not.toContain('Escrito por Fixture');
    expect(blank).toContain('Currículo');
    expect(blank).toContain('Feed RSS');
    settings.footer_text = null;
    expect(renderToStaticMarkup(await PublicShell({ children: null, section: 'home' }))).toContain('Escrito por Fixture.');
  });
  it('uses a native anchor to the only public CV', async () => {
    const html = renderToStaticMarkup(await PublicShell({ children: null, section: 'home' }));
    // SSR gives both next/link and native anchors an href. The Next Link stub
    // marks the component that would otherwise intercept the hydrated click.
    const resumeLink = html.match(new RegExp(`<a[^>]+href="/pt/resume"[^>]*>Currículo</a>`))?.[0];
    expect(resumeLink).toBeDefined();
    expect(resumeLink).not.toContain('data-client-navigation');
    expect(getPublicResumeRelease).not.toHaveBeenCalled();
  });
});

it('opens social profiles and both RSS links separately, but keeps the CV in the current tab', async () => {
  const profile = {
    ...await getPublicSiteProfile(),
    github_url: 'https://github.com/example',
    linkedin_url: 'https://www.linkedin.com/in/example/',
  };
  const html = renderToStaticMarkup(await PublicShell({
    section: 'home', children: SocialLinks({ profile, includeRss: true }),
  }));
  const anchorTags = html.match(/<a\b[^>]*>/g) ?? [];

  for (const [href, count] of [
    ['https://github.com/example', 1],
    ['https://www.linkedin.com/in/example/', 1],
    ['/pt/rss.xml', 2],
  ] as const) {
    const links = anchorTags.filter(tag => tag.includes(`href="${href}"`));
    expect(links).toHaveLength(count);
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toMatch(/rel="[^"]*\bnoopener\b/);
    }
  }
  const cv = anchorTags.find(tag => tag.includes('href="/pt/resume"'));
  expect(cv).toBeDefined();
  expect(cv).not.toContain('target=');
});
