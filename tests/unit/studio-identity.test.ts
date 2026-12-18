import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import StudioLayout, { generateMetadata } from '@/app/studio/layout';

const profile = vi.hoisted(() => ({
  site_title: 'Bruno Freitas',
  browser_title: 'Bruno Freitas | Explorando IA',
}));

vi.mock('@/features/settings/service', () => ({
  getPublicSiteProfile: async () => profile,
}));
vi.mock('@/features/auth/actions', () => ({ signOutAction: async () => {} }));
vi.mock('@/app/studio/navigation', () => ({ StudioNavigation: () => null }));
vi.mock('@/features/editorial/theme-toggle', () => ({ ThemeToggle: () => null }));

it('renders the saved site title in the Studio wordmark', async () => {
  const html = renderToStaticMarkup(await StudioLayout({ children: null }));

  expect(html).toContain('href="/studio">Bruno Freitas<span aria-hidden="true">.</span>');
});

it('uses the saved browser title instead of the default brand in the Studio tab', async () => {
  await expect(generateMetadata()).resolves.toMatchObject({
    title: { absolute: 'Studio · Bruno Freitas | Explorando IA' },
  });
});
