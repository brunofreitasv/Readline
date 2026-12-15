import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PublicShell } from '@/features/blog/public-shell';
import { getPublicResumeRelease } from '@/features/resume/service';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: string }) =>
    createElement('a', { href, 'data-client-navigation': true }, children),
}));
vi.mock('@/features/blog/header', () => ({ BlogHeader: () => null }));
vi.mock('@/features/settings/service', () => ({
  getPublicSiteProfile: async () => ({ site_title: 'Fixture', identity_source_locale: null }),
}));
vi.mock('@/features/resume/service', () => ({ getPublicResumeRelease: vi.fn() }));

describe('résumé footer document navigation', () => {
  it.each([['pt', 'Currículo'], ['en', 'Resume']] as const)('uses a native anchor in the %s shell', async (locale, label) => {
    const html = renderToStaticMarkup(await PublicShell({ children: null, locale, section: 'home' }));
    // SSR gives both next/link and native anchors an href. The Next Link stub
    // marks the component that would otherwise intercept the hydrated click.
    const resumeLink = html.match(new RegExp(`<a[^>]+href="/${locale}/resume"[^>]*>${label}</a>`))?.[0];
    expect(resumeLink).toBeDefined();
    expect(resumeLink).not.toContain('data-client-navigation');
    expect(getPublicResumeRelease).not.toHaveBeenCalled();
  });
});
