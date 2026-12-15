import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsSectionForm } from '@/features/settings/section-form';
import { SettingsViews } from '@/features/settings/settings-views';
import type { SettingsDraft } from '@/features/settings/draft-schema';
vi.mock('@/features/settings/draft-actions', () => ({ saveSettingsSection: vi.fn() }));
const initial: SettingsDraft<'profile'> = {
  section: 'profile', revision: 1, sourceLocale: 'pt', isPublished: false,
  localized: { pt: { title: 'Novo perfil', bio: 'Texto' }, en: { title: 'Profile', bio: 'Old text' } },
  shared: { github_url: '', linkedin_url: '' },
};
describe('settings editor presentation', () => {
  it('initially selects the profile and keeps the other sections mounted but hidden', () => {
    const html = renderToStaticMarkup(createElement(SettingsViews, {
      profile: createElement('p', null, 'Profile buffer'),
      identity: createElement('p', null, 'Identity buffer'),
      usage: createElement('p', null, 'AI usage'),
    }));
    expect(html).toMatch(/role="tabpanel"[^>]*>\s*<p>Profile buffer/);
    expect(html).toMatch(/role="tabpanel"[^>]*hidden=""[^>]*>\s*<p>Identity buffer/);
    expect(html).toMatch(/role="tabpanel"[^>]*hidden=""[^>]*>\s*<p>AI usage/);
  });
  it('renders a single editable original with one explicit publication action', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionForm, { initial }));
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Salvar e publicar<\/button>/);
    expect(html).toContain('Idioma do texto');
    expect(html).toContain('Novo perfil');
    expect(html).not.toContain('Old text');
    expect(html).not.toMatch(/Tradução|Preparar publicação|Revisão|Histórico/);
  });
});
