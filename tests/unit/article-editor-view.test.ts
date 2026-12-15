import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ArticleEditor } from '@/features/articles/editor';
import { ApprovalPanel } from '@/features/publishing/approval-panel';
import type { Revision } from '@/features/articles/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/features/articles/actions', () => ({}));
vi.mock('@/features/ai/review-actions', () => ({}));
vi.mock('@/features/publishing/actions', () => ({}));
vi.mock('@/features/translations/actions', () => ({}));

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

  it('offers one enabled publication action for the saved original without pair review or AI', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, {
      preview: { ...original, findings: [], publishedRevisionId: null, publishedSlug: null },
    }));
    expect(html.match(/>Publicar original<\/button>/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button">Publicar original/);
    expect(html).not.toMatch(/Preparar publicação|revisão das duas versões/);
  });

  it('blocks publication while unsaved or while saved findings are unacknowledged', () => {
    for (const props of [
      { publishDisabled: true, findings: [] },
      { findings: [{ id: 'finding', status: 'inconclusive' as const }] },
    ]) {
      const html = renderToStaticMarkup(createElement(ApprovalPanel, {
        publishDisabled: props.publishDisabled,
        preview: { ...original, findings: props.findings, publishedRevisionId: null, publishedSlug: null },
      }));
      expect(html).toMatch(/<button[^>]+disabled="">Publicar original/);
    }
  });

});
