import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ResumeEditor } from '@/features/resume/editor';
import type { ResumeStudioState } from '@/features/resume/service';
vi.mock('@/features/resume/actions', () => ({ updateResume: vi.fn() }));
const content = { summary: 'Resumo salvo', experience: [], education: [], skills: [] };
const state: ResumeStudioState = {
  content: { pt: content, en: { ...content, summary: 'Old summary' } },
  revision: 3, reviewed: false, release: null, sourceLocale: 'pt', sourceVersion: 2,
  translationSourceVersion: 1, activeRequestId: null, preparationStatus: 'stale',
  preparedCandidate: null, preparationError: null, history: [],
};
describe('curriculum editor presentation', () => {
  it('shows one next action, separate original sections and a hidden review view', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: state }));
    expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>Editar original/);
    expect(html).toMatch(/class="studio-button studio-button--primary"[^>]*>Preparar publicação/);
    expect(html.match(/class="studio-button studio-button--primary"/g)).toHaveLength(1);
    expect(html.match(/class="studio-edit-section"/g)).toHaveLength(4);
    expect(html).toContain('Tradução e revisão');
    expect(html).not.toContain('Publicar nos dois idiomas</button>');
  });
  it('does not expose review or publication actions before a prepared candidate is applied', () => {
    const html = renderToStaticMarkup(createElement(ResumeEditor, { initial: {
      ...state, preparationStatus: 'running', preparedCandidate: content, activeRequestId: '00000000-0000-4000-8000-000000000001',
    } }));
    expect(html).toContain('Revisar tradução');
    expect(html).not.toContain('Publicar nos dois idiomas</button>');
    expect(html).not.toContain('Confirmar revisão da tradução</button>');
  });
});
