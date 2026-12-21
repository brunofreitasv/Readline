import { createElement, type ComponentType, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ArticleEditor } from '@/features/articles/editor';
import { InterfaceLocaleProvider } from '@/features/interface-language/provider';
import { ApprovalPanel, ConfirmedPublicationStatus } from '@/features/publishing/approval-panel';
import type { Revision } from '@/features/articles/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/features/articles/actions', () => ({}));
vi.mock('@/features/ai/review-actions', () => ({}));
vi.mock('@/features/distribution/actions', () => ({}));
vi.mock('@/features/publishing/actions', () => ({}));

const callbacks = { onPublicationConfirmed: () => {}, onPublicationChange: () => {}, onFindingsChange: async () => {} };

const original: Revision = {
  id: 'original', articleId: 'article', locale: 'en', title: 'English original', body: 'Draft',
  slug: 'original', tags: [], hash: 'a'.repeat(64), sourceRevisionId: null, createdAt: '2026-12-15T00:00:00Z',
};

const noRequirements = {
  effects: { token: 'c'.repeat(64), channels: [] },
  renderedBody: '<p>Texto original.</p>',
  requirements: { ids: [], gap: false, token: 'b'.repeat(64) },
  coverage: { gap: false, checkedRevisionId: null, claimOnly: false },
};

describe('one editable original', () => {
  it('keeps the confirmed public link and distribution status available without a preview', () => {
    const html = renderToStaticMarkup(createElement(ConfirmedPublicationStatus, {
      publication: { ...original, lifecycleToken: 'a'.repeat(64) },
    }));
    expect(html).toContain('Publicado no blog.');
    expect(html).toContain('href="/en/articles/original"');
    expect(html).toContain('Andamento da distribuição');
    expect(html).not.toContain('>Publicar no blog</button>');
  });
  it('defaults to Portuguese and offers English only on creation', () => {
    const html = renderToStaticMarkup(createElement(ArticleEditor, {
      initial: { ...original, articleId: '', locale: 'pt', title: '', body: '', slug: '' }, current: null, history: [],
    }));
    expect(html).toContain('Idioma original');
    expect(html).toContain('Nenhuma alteração');
    expect(html).toContain('Continuar para revisão');
    expect(html).not.toContain('>Salvar versão</button>');
    expect(html).toContain('Detalhes');
    expect(html).not.toContain('Remover artigo');
    expect(html).toContain('data-preview-source="Versão em edição"');
    expect(html).not.toContain('name="slug"');
    expect(html).not.toContain('Salvar versão e revisar');
    expect(html).toMatch(/<option value="pt" selected="">Português/);
    expect(html).toMatch(/<option value="en">Inglês/);
    const existing = renderToStaticMarkup(createElement(ArticleEditor, { initial: original, current: original, history: [] }));
    expect(existing).not.toContain('Idioma original:');
    expect(existing).not.toContain('<select');
    expect(existing).not.toMatch(/Preparar publicação|revisão das duas versões|Usar este idioma como original/);
  });

  it('restores the timestamp for a saved draft without starting an AI review', () => {
    const html = renderToStaticMarkup(createElement(ArticleEditor, {
      initial: { ...original, articleId: original.articleId, title: 'Draft title' }, current: original, history: [],
      workingToken: 'token', savedAt: '2026-12-19T21:44:00.000Z',
    }));
    expect(html).toContain('Rascunho salvo às 18h44');
    expect(html.match(/>Salvar versão<\/button>/g)).toHaveLength(1);
    expect(html).toMatch(/<header class="studio-editor-header">.*>Remover artigo<\/button>.*<\/header><div class="studio-editor-sticky">.*>Salvar versão<\/button>/);
    expect(html).not.toContain('Revisão em andamento');
  });

  it('shows the untitled legacy draft state and keeps version save disabled without a title', () => {
    const html = renderToStaticMarkup(createElement(ArticleEditor, {
      initial: { ...original, title: '', slug: '', articleId: original.articleId }, current: original, history: [],
      workingToken: 'token', savedAt: null,
    }));
    expect(html).toContain('Rascunho sem título salvo');
    expect(html).toContain('Inclua um título para salvar uma versão.');
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>Salvar versão/);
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
    expect(markup).not.toMatch(/Cancelar tradução|Gerar versão|Em fila/);
  });

  it('offers one publication action but waits for the exact preview to render', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
      preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false },
    }));
    expect(html.match(/>Publicar no blog<\/button>/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button" disabled="">Publicar no blog/);
    expect(html).toContain("Carregando a prévia da versão salva");
    expect(html).not.toMatch(/Preparar publicação|revisão das duas versões/);
  });

  it('reports completed scoped coverage even when a sole claim closed the coverage gap', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
      preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [],
        publishedRevisionId: null, publishedSlug: null, wasPublished: false,
        coverage: { gap: false, checkedRevisionId: null, claimOnly: true } },
    }));
    expect(html).toContain('Checagem concluída para uma afirmação corrigida.');
    expect(html).not.toContain('Esta versão não passou por checagem factual.');
  });

  it('warns about a failed scoped attempt without requiring acknowledgment', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
      checks: [{ id: 'claim', suggestion: 'Git começou em 2005.', recheckStatus: 'failed' }],
      preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [],
        publishedRevisionId: null, publishedSlug: null, wasPublished: false,
        requirements: { ...noRequirements.requirements, incomplete: true } },
    }));
    expect(html).toContain('Checagem limitada à afirmação corrigida · Não concluída');
    expect(html).toContain('Git começou em 2005.');
    expect(html).toContain('A checagem factual desta versão está incompleta.');
    expect(html).not.toContain('type="checkbox"');
    expect(html).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button" disabled="">Publicar no blog/);
  });

  it('shows nonblocking evidence warnings but requires confirmation for an unresolved contradiction', () => {
    const findings = [
      { id: 'contradiction', quote: 'Claim contradicted.', phase: 'factual' as const, outcome: 'challenged' as const },
      { id: 'unknown', quote: 'Claim without evidence.', phase: 'factual' as const, outcome: 'insufficient' as const },
      { id: 'mixed', quote: 'Claim with mixed sources.', phase: 'factual' as const, outcome: 'mixed' as const },
    ];
    const preview = { ...original, review: null, lifecycleToken: 'a'.repeat(64),
      ...noRequirements, findings, publishedRevisionId: null, publishedSlug: null, wasPublished: false };
    const advisoryHtml = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, preview }));
    expect(advisoryHtml).toContain('Algumas afirmações não têm evidência suficiente.');
    expect(advisoryHtml).toContain('Há afirmações com evidências divergentes ou ressalvas.');
    expect(advisoryHtml).not.toContain('type="checkbox"');
    expect(advisoryHtml).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button" disabled="">Publicar no blog/);
    const contradictedHtml = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
      preview: { ...preview, requirements: { ...preview.requirements, ids: ['contradiction'] } },
    }));
    expect(contradictedHtml.match(/type="checkbox"/g)).toHaveLength(1);
    expect(contradictedHtml).toContain('Publicar apesar desta contradição');
    expect(contradictedHtml).toMatch(/<button[^>]+class="studio-button studio-button--primary" type="button" disabled="">Publicar/);
  });

  it('keeps article-level withdrawal for an older live edition without exposing an edition editor', () => {
    const preview = { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false, hasHistoricalPublication: true };
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, preview }));
    expect(html).toContain('Retirar do blog');
    expect(html).not.toMatch(/Preparar LinkedIn|Retirar versão em|Gerar versão/);
  });

  it('explains a conflicting historical publication and enables deliberate withdrawal, not publication', () => {
    const preview = { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: true,
      hasHistoricalPublication: true, publicationSourceConflict: true };
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, preview }));
    expect(html).toContain('Retire o artigo e todas as versões publicadas antes de publicar o original deste editor.');
    expect(html).toMatch(/<button[^>]+disabled="">Atualizar no blog/);
    expect(html).toMatch(/<button[^>]*class="studio-button studio-button--danger" type="button" aria-haspopup="dialog">Retirar do blog/);
  });

  it('blocks publication while unsaved or while saved findings are unacknowledged', () => {
    for (const props of [
      { publishDisabled: true, findings: [] },
      { findings: [{ id: 'finding', quote: 'Trecho', phase: 'factual' as const }] },
    ]) {
      const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks,
        publishDisabled: props.publishDisabled,
        preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: props.findings,
          requirements: { ...noRequirements.requirements, ids: props.findings.map(finding => finding.id) }, publishedRevisionId: null, publishedSlug: null, wasPublished: false },
      }));
      expect(html).toMatch(/<button[^>]+disabled="">Publicar/);
    }
  });

  it('shows one blocking instruction while a review is active', () => {
    const html = renderToStaticMarkup(createElement(ApprovalPanel, { ...callbacks, reviewActive: true,
      preview: { ...original, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false },
    }));
    expect(html.match(/Aguarde ou cancele a revisão para publicar/g) ?? []).toHaveLength(1);
    expect(html).not.toContain('Você pode publicar mesmo assim');
    expect(html).toMatch(/<button[^>]+disabled="">Publicar/);
  });

});

describe('article authoring interface language', () => {
  const Provider: ComponentType<PropsWithChildren<{ locale: 'en' }>> = InterfaceLocaleProvider as
    ComponentType<PropsWithChildren<{ locale: 'en' }>>;
  it('renders English editor and review controls around a Portuguese draft without changing its language', () => {
    const draft = { ...original, locale: 'pt' as const, title: 'Texto escrito em português' };
    const html = renderToStaticMarkup(createElement(Provider, { locale: 'en' }, createElement(ArticleEditor, {
      initial: draft, current: draft, history: [],
    })));
    expect(html).toContain('Article editor');
    expect(html).toContain('Review article');
    expect(html).toContain('Loading publication');
    expect(html).toMatch(/lang="pt"[^>]*value="Texto escrito em português"/);
    expect(html).not.toContain('Idioma original:');
    expect(html).not.toContain('Original language:');
  });

  it('uses English publication controls with no edit to the original article URL or text', () => {
    const draft = { ...original, locale: 'pt' as const, title: 'Texto escrito em português' };
    const html = renderToStaticMarkup(createElement(Provider, { locale: 'en' }, createElement(ApprovalPanel, { ...callbacks,
      preview: { ...draft, review: null, lifecycleToken: 'a'.repeat(64), ...noRequirements, findings: [], publishedRevisionId: null, publishedSlug: null, wasPublished: false },
    })));
    expect(html).toContain('Exact publication preview');
    expect(html).not.toContain('<summary>Exact publication preview</summary>');
    expect(html).toContain('/pt/artigos/original');
    expect(html).toContain('<h3 lang="pt">Texto escrito em português</h3>');
    expect(html).toMatch(/>Publish on the blog<\/button>/);
  });
});
