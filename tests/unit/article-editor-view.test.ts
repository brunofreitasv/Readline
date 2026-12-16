import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ArticleEditor } from '@/features/articles/editor';
import { ApprovalPanel } from '@/features/publishing/approval-panel';
import type { Revision } from '@/features/articles/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/features/articles/actions', () => ({}));
vi.mock('@/features/ai/review-actions', () => ({}));
vi.mock('@/features/distribution/actions', () => ({}));
vi.mock('@/features/publishing/actions', () => ({}));

const callbacks = { onPublicationChange: () => {}, onFindingsChange: async () => {} };

const original: Revision = {
  id: 'original', articleId: 'article', locale: 'en', title: 'English original', body: 'Draft',
  slug: 'original', tags: [], hash: 'a'.repeat(64), sourceRevisionId: null, createdAt: '2026-12-15T00:00:00Z',
};

describe('one editable original', () => {
  it('defaults to Portuguese and offers English only on creation', () => {
    const html = renderToStaticMarkup(createElement(ArticleEditor, {
      initial: { ...original, articleId: '', locale: 'pt', title: '', body: '', slug: '' }, current: null, history: [],
    }));
    expect(html).toContain('Idioma original');
    expect(html).toMatch(/<option value="pt" selected="">Português/);
    expect(html).toMatch(/<option value="en">Inglês/);
    const existing = renderToStaticMarkup(createElement(ArticleEditor, { initial: original, current: original, history: [] }));
    expect(existing).toContain('Idioma original: Inglês');
    expect(existing).not.toContain('<select');
    expect(existing).not.toMatch(/Preparar publicação|revisão das duas versões|Usar este idioma como original/);
  });

  it('does not mount translation actions or job state even for an existing active legacy edition', () => {
    const props = {
      initial: original, current: original, history: [],
      archivedEditions: createElement('details', null, 'Arquivo preservado'),
      // Model the legacy server data that previously activated the optional panel.
      edition: { locale: 'pt' as const, source: { id: 'p', revisionId: original.id, hash: original.hash, publishedAt: original.createdAt },
        enabled: true, edition: null, sourceConflict: false,
        job: { id: 'job', status: 'queued' as const, errorCode: null, retryable: false, usageUnresolved: true } },
    };
    const markup = renderToStaticMarkup(createElement(ArticleEditor, props));
    expect(markup).toContain('Arquivo preservado');
    expect(markup).toContain('Revisar artigo');
    expect(markup).not.toMatch(/Versão em|Cancelar tradução|Gerar versão|Em fila/);
  });

  it('offers one enabled publication action for the saved original without pair review or AI', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
      preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false },
    }));
    expect(html.match(/>Publicar<\/button>/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button">Publicar/);
    expect(html).not.toMatch(/Preparar publicação|revisão das duas versões/);
  });

  it('keeps article-level withdrawal for an older live edition without exposing an edition editor', () => {
    const preview = { ...original, review: null, lifecycleToken: 'a'.repeat(64), findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false, hasHistoricalPublication: true };
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, preview }));
    expect(html).toContain('Retirar do blog');
    expect(html).not.toMatch(/Preparar LinkedIn|Retirar versão em|Gerar versão/);
  });

  it('explains a conflicting historical publication and enables deliberate withdrawal, not publication', () => {
    const preview = { ...original, review: null, lifecycleToken: 'a'.repeat(64), findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: true,
      hasHistoricalPublication: true, publicationSourceConflict: true };
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, preview }));
    expect(html).toContain('Retire o artigo e todas as versões publicadas antes de publicar o original deste editor.');
    expect(html).toMatch(/<button[^>]+disabled="">Publicar atualização/);
    expect(html).toMatch(/<button[^>]*class="studio-button studio-button--danger" type="button">Retirar do blog/);
  });

  it('blocks publication while unsaved or while saved findings are unacknowledged', () => {
    for (const props of [
      { publishDisabled: true, findings: [] },
      { findings: [{ id: 'finding', quote: 'Trecho', phase: 'factual' as const }] },
    ]) {
      const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
        publishDisabled: props.publishDisabled,
        preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), findings: props.findings, publishedRevisionId: null, publishedSlug: null, wasPublished: false },
      }));
      expect(html).toMatch(/<button[^>]+disabled="">Publicar/);
    }
  });

});
