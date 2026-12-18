import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsSectionForm } from '@/features/settings/section-form';
import SettingsPage from '@/app/studio/settings/page';
import { InterfaceLocaleProvider } from '@/features/interface-language/provider';
import { InterfaceLanguageForm } from '@/features/interface-language/form';
import { SettingsViews } from '@/features/settings/settings-views';
import { settingsSaveSchema, type SettingsDraft } from '@/features/settings/draft-schema';
vi.mock('@/features/interface-language/actions', () => ({ saveInterfaceLocale: vi.fn() }));
vi.mock('@/features/distribution/actions', () => ({}));
vi.mock('@/features/distribution/repository', () => ({ getBufferSettings: async () => null }));
vi.mock('@/features/distribution/config', () => ({ readBufferConfig: () => null }));
vi.mock('@/features/settings/draft-actions', () => ({ saveSettingsSection: vi.fn() }));
const mocks = vi.hoisted(() => ({ getSettingsDraft: vi.fn(), getSettingsRecovery: vi.fn() }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));
vi.mock('@/features/ai/budget', () => ({ readAiConfig: () => null }));
vi.mock('@/features/settings/service', () => ({ getMonthlyUsage: async () => 0 }));
vi.mock('@/features/settings/draft-service', () => mocks);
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
      distribution: createElement('p', null, 'Delivery settings'),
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
    expect(html).not.toContain('Idioma do original');
    expect(html).toContain('lang="pt-BR"');
    expect(html).toContain('Novo perfil');
    expect(html).not.toContain('Old text');
    expect(html).not.toMatch(/Tradução|Preparar publicação|Revisão|Histórico/);
  });
  it('renders both editable settings sections without loading or showing historical records', async () => {
    mocks.getSettingsDraft.mockImplementation(async (section) => section === 'profile' ? initial : {
      section: 'identity', revision: 1, sourceLocale: 'pt', isPublished: true,
      content: { slogan: 'Current slogan' }, shared: { site_title: 'Readline', browser_title: 'Blog', footer_text: 'Footer sample', theme_line: 'Tópicos do autor' },
    });
    mocks.getSettingsRecovery.mockResolvedValue({
      legacyPublished: { en: { bio: 'Old public text' } },
      legacyDraft: { localized: { en: { slogan: 'Old public slogan' } } }, history: [],
    });
    const html = renderToStaticMarkup(await SettingsPage());
    expect(html).toContain('Novo perfil');
    expect(html).toContain('Current slogan');
    expect(html).toContain('Texto do rodapé');
    expect(html).toContain('Footer sample');
    expect(html).toContain('Linha temática');
    expect(html).toContain('Tópicos do autor');
    expect(html.match(/>Distribuição<\/button>/g)).toHaveLength(1);
    expect(html).toContain('Chave não configurada');
    expect(html).not.toMatch(/Histórico somente para consulta|Registro legado|Textos publicados antes da versão única|Old public/);
    expect(mocks.getSettingsRecovery).not.toHaveBeenCalled();
  });
});

it('localizes the settings controls in English while preserving Portuguese user content', () => {
  const settings = createElement(SettingsViews, {
    profile: createElement(SettingsSectionForm, { initial }),
    identity: null, usage: null, distribution: null,
    language: createElement(InterfaceLanguageForm, { saved: 'en' }),
  });
  const context = { locale: 'en' as const, children: settings };
  const html = renderToStaticMarkup(createElement(InterfaceLocaleProvider, context));
  expect(html).toContain('Public profile');
  expect(html).toContain('Interface language');
  expect(html).toContain('Save and publish');
  expect(html).toContain('Save language');
  expect(html).toContain('<option value="en" lang="en-US" selected="">English</option>');
  expect(html).toContain('Novo perfil');
  expect(html).toContain('lang="pt-BR"');
});
