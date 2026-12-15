import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SettingsSectionForm } from '@/features/settings/section-form';
import { SettingsViews } from '@/features/settings/settings-views';
import type { SettingsDraft } from '@/features/settings/draft-schema';
vi.mock('@/features/settings/draft-actions', () => ({ updateSettingsDraft: vi.fn() }));
const initial: SettingsDraft<'profile'> = {
  section: 'profile', revision: 1, sourceLocale: 'pt', sourceVersion: 2,
  translationSourceVersion: 1, activeRequestId: null,
  preparationStatus: 'stale', preparationError: null, reviewed: false,
  localizedIsPublic: true, isPublished: false, preparedCandidate: null, history: [],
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
  it('announces a completed candidate without implying it has already been applied', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionForm, { initial: {
      ...initial, preparationStatus: 'running', preparedCandidate: { title: 'New profile', bio: 'Translated' },
      activeRequestId: '00000000-0000-4000-8000-000000000001',
    } }));
    expect(html).toContain('Tradução preparada. Confira antes de usar.');
    expect(html).not.toContain('Preparando a tradução…');
    expect(html).not.toContain('Publicar nos dois idiomas</button>');
  });
  it('offers just the next primary action for a stale translation', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionForm, { initial }));
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html).toMatch(/class="studio-button studio-button--primary"[^>]*>Preparar publicação/);
    expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>Editar original/);
    expect(html).not.toContain('Confirmar revisão das duas versões</button>');
    expect(html).not.toContain('Publicar nos dois idiomas</button>');
  });
});
