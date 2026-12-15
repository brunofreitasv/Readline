import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ResumeEditor } from '@/features/resume/editor';
import type { ResumeStudioState } from '@/features/resume/service';
vi.mock('@/features/resume/actions', () => ({ updateResume: vi.fn() }));
const content = { summary: 'Resumo salvo', experience: [], education: [], skills: [] };
const state: ResumeStudioState = {
  content, legacyDrafts: { pt: content, en: { ...content, summary: 'Old summary' } },
  revision: 3, release: null, sourceLocale: 'pt', history: [],
};
describe('curriculum editor presentation', () => {
  it('shows one original, four separate sections, and explicit publication without AI or review', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: state }));
    expect(html).toContain('Original · Português');
    expect(html).toMatch(/class="studio-button studio-button--primary"[^>]*>Publicar currículo/);
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html.match(/class="studio-edit-section"/g)).toHaveLength(4);
    expect(html.match(/<textarea/g)).toHaveLength(1);
    expect(html).toContain('Old summary');
    expect(html).not.toContain('<select');
    expect(html).not.toMatch(/role="tab|Preparar publicação|Tradução e revisão|Editar tradução/);
  });
  it('does not offer to publish an empty original and does not offer a second language buffer', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: {
      ...state, content: { ...content, summary: '' }, legacyDrafts: null, sourceLocale: 'en',
    } }));
    expect(html).toContain('Original · Inglês');
    expect(html).not.toContain('Publicar currículo</button>');
    expect(html).not.toMatch(/<select|<option|Trocar idioma|Confirmar idioma/);
  });
  it('can intentionally replace a legacy paired release even without a new draft edit', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: {
      ...state, release: { revision: 3, publishedAt: '2026-12-15T00:00:00Z', withdrawnAt: null, sourceLocale: 'pt', canonicalOnly: false, content: { pt: content, en: { ...content, summary: 'Frozen English' } } },
    } }));
    expect(html).toContain('Publicar currículo</button>');
    expect(html).toContain('Retirar publicação</button>');
    expect(html).toContain('Versão publicada no site');
    expect(html).toContain('Frozen English');
  });
  it('keeps a withdrawn canonical snapshot available to copy alongside a different draft', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: {
      ...state, release: { revision: 2, publishedAt: '2026-12-15T00:00:00Z', withdrawnAt: '2026-12-15T00:01:00Z',
        sourceLocale: 'pt', canonicalOnly: true, content: { pt: { ...content, summary: 'Texto publicado no passado' } } },
    } }));
    expect(html).toContain('Versão retirada do site');
    expect(html).toContain('Texto publicado no passado');
    expect(html).toContain('Resumo salvo');
    expect(html).not.toContain('Retirar publicação</button>');
  });
});
