import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ResumeEditor } from '@/features/resume/editor';
vi.mock('@/features/resume/actions', () => ({ updateResume: vi.fn() }));
const content = { summary: 'Resumo salvo', experience: [], education: [], skills: [] };
const state = {
  content, legacyDrafts: { pt: content, en: { ...content, summary: 'Old summary' } },
  revision: 3, release: null, sourceLocale: 'pt' as const, history: [],
};
describe('curriculum editor presentation', () => {
  it('shows one original, four separate sections, and explicit publication without AI or review', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: state }));
    expect(html).toContain('<legend>Conteúdo</legend>');
    expect(html).not.toContain('Original ·');
    expect(html).toMatch(/class="studio-button studio-button--primary"[^>]*>Publicar currículo/);
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html.match(/class="studio-edit-section"/g)).toHaveLength(4);
    expect(html.match(/<textarea/g)).toHaveLength(1);
    expect(html).not.toContain('Old summary');
    expect(html).not.toContain('Conteúdo anterior (privado)');
    expect(html).not.toContain('<select');
    expect(html).not.toMatch(/role="tab|Preparar publicação|Tradução e revisão|Editar tradução/);
  });
  it('does not offer to publish an empty original and does not offer a second language buffer', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: {
      ...state, content: { ...content, summary: '' }, sourceLocale: 'en',
    } }));
    expect(html).toContain('<legend>Conteúdo</legend>');
    expect(html).toContain('lang="en-US"');
    expect(html).not.toContain('Publicar currículo</button>');
    expect(html).not.toMatch(/<select|<option|Trocar idioma|Confirmar idioma/);
  });
  it('can intentionally replace a legacy paired release even without a new draft edit', () => {
    const release = { revision: 3, publishedAt: '2026-12-15T00:00:00Z', withdrawnAt: null, sourceLocale: 'pt' as const,
      canonicalOnly: false, content: { pt: content, en: { ...content, summary: 'Frozen English' } } };
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: { ...state, release } }));
    expect(html).toContain('Publicar currículo</button>');
    expect(html).toContain('Retirar publicação</button>');
    expect(html).not.toContain('Versão publicada no site');
    expect(html).not.toContain('Frozen English');
  });
  it('shows the current draft and withdrawal status without a historical snapshot', () => {
    const release = { revision: 2, publishedAt: '2026-12-15T00:00:00Z', withdrawnAt: '2026-12-15T00:01:00Z',
      sourceLocale: 'pt' as const, canonicalOnly: true, content: { pt: { ...content, summary: 'Texto publicado no passado' } } };
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: { ...state, release } }));
    expect(html).toContain('Currículo retirado.');
    expect(html).not.toContain('Texto publicado no passado');
    expect(html).toContain('Resumo salvo');
    expect(html).not.toContain('Retirar publicação</button>');
  });
});

it('shows an English editor without translating the Portuguese résumé or changing its language', () => {
  const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: state, interfaceLocale: 'en' }));
  expect(html).toContain('Professional summary');
  expect(html).toContain('Publish résumé');
  expect(html).toContain('lang="pt-BR"');
  expect(html).toContain('Resumo salvo');
  expect(html).not.toContain('Original ·');
});

it('localizes the publication timestamp without shifting its UTC day', () => {
  const release = { revision: 2, publishedAt: '2026-12-17T00:30:00Z', withdrawnAt: null,
    sourceLocale: 'pt' as const, canonicalOnly: true, content: { pt: content } };
  const render = (interfaceLocale: 'pt' | 'en') =>
    renderToStaticMarkup(createElement(ResumeEditor, { initial: { ...state, release }, interfaceLocale }));
  expect(render('en')).toMatch(/Published on <time[^>]*>12\/17\/2026/);
  expect(render('pt')).toMatch(/Publicado em <time[^>]*>17\/12\/2026/);
});
