import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsSectionForm } from '@/features/settings/section-form';
import { SettingsHistory } from '@/features/settings/settings-history';
import { SettingsViews } from '@/features/settings/settings-views';
import { settingsSaveSchema, type SettingsDraft } from '@/features/settings/draft-schema';
vi.mock('@/features/settings/draft-actions', () => ({ saveSettingsSection: vi.fn() }));
const initial: SettingsDraft<'profile'> = {
  section: 'profile', revision: 1, sourceLocale: 'pt', isPublished: false,
  content: { title: 'Novo perfil', bio: 'Texto' },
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
  it('rejects a locale or old alternate payload at the server action boundary', () => {
    const payload = { section: 'profile', revision: initial.revision, content: initial.content, shared: initial.shared };
    expect(settingsSaveSchema.safeParse(payload).success).toBe(true);
    expect(settingsSaveSchema.safeParse({ ...payload, locale: 'en' }).success).toBe(false);
    expect(settingsSaveSchema.safeParse({ ...payload, sourceLocale: 'en' }).success).toBe(false);
    expect(settingsSaveSchema.safeParse({ ...payload, localized: { pt: payload.content } }).success).toBe(false);
  });
  it('renders a single editable original with one explicit publication action', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionForm, { initial }));
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Salvar e publicar<\/button>/);
    expect(html).not.toContain('Idioma do texto');
    expect(html).not.toContain('<select');
    expect(html).toContain('Idioma do original: português');
    expect(html).toContain('lang="pt-BR"');
    expect(html).toContain('Novo perfil');
    expect(html).not.toContain('Old text');
    expect(html).not.toMatch(/Tradução|Preparar publicação|Revisão|Histórico/);
  });
  it('does not label older or reconstructed settings records as a private draft', () => {
    const html = renderToStaticMarkup(createElement(SettingsHistory, {
      recovery: { legacyPublished: null, legacyDraft: { localized: { en: { slogan: 'Old public slogan' } } }, history: [] },
    }));
    expect(html).toContain('<details');
    expect(html).not.toMatch(/<details[^>]*open/);
    expect(html).toContain('Registro legado');
    expect(html).toContain('Old public slogan');
    expect(html).not.toMatch(/rascunho/i);
    expect(html).not.toContain('<form');
  });
});
