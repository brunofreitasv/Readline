import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PublishedEditionPanel } from '@/features/translations/published-edition-panel';
import { editionRelation, type PublishedArticle } from '@/features/blog/edition';
import type { PublishedTranslationState } from '@/features/translations/service';

vi.mock('@/features/translations/actions', () => ({}));
vi.mock('@/features/publishing/actions', () => ({}));

const original: PublishedArticle = {
  id:'publication-pt',revisionId:'revision-pt',articleId:'article',locale:'pt',slug:'origem',title:'Original',body:'',
  tags:[],hash:'a'.repeat(64),sourceRevisionId:null,createdAt:'2026-12-15T00:00:00+00:00',
  editionKind:'legacy',translationSourcePublishedAt:null,
};
const translated: PublishedArticle = {
  ...original,id:'publication-en',revisionId:'revision-en',locale:'en',slug:'edition',sourceRevisionId:original.revisionId,
  editionKind:'ai_translation',translationSourcePublishedAt:original.createdAt,
};

describe('optional edition display', () => {
  it('uses exact source revision and release timestamp, and distinguishes legacy editions', () => {
    expect(editionRelation(translated, original)).toBe('current');
    expect(editionRelation(original, translated)).toBe('current');
    expect(editionRelation(translated, {...original, revisionId:'new'})).toBe('stale');
    expect(editionRelation(translated, {...original, createdAt:'2026-12-16T00:00:00+00:00'})).toBe('stale');
    expect(editionRelation({...translated, editionKind:'legacy', translationSourcePublishedAt:null}, original)).toBe('current');
    expect(editionRelation(translated, null)).toBe('unavailable');
    expect(editionRelation({...translated, sourceRevisionId: null}, original)).toBe('unrelated');
  });

  it('offers an optional one-click action only after publish and explains disabled AI', () => {
    const state: PublishedTranslationState = {locale:'en', source:null, enabled:false, edition:null, job:null, sourceConflict:false};
    const render = (value: PublishedTranslationState) => renderToStaticMarkup(createElement(PublishedEditionPanel, {
      articleId:'article',state:value,onChange:vi.fn(),
    })).replaceAll('<!-- -->','');
    expect(render(state)).toBe('');
    const source = {id:original.id, revisionId:original.revisionId, hash:original.hash, publishedAt:original.createdAt};
    expect(render({...state, source})).toContain('Configure o Gemini');
    expect(render({...state, source})).toMatch(/disabled="">Gerar versão em inglês/);
    expect(render({...state, source, enabled:true})).toMatch(/<button(?![^>]*disabled)[^>]*>Gerar versão em inglês/);
    expect(render({...state, source, enabled:true, job:{id:'job',status:'queued',retryable:false,usageUnresolved:false,errorCode:null}})).toContain('Cancelar tradução');
    const stale = render({...state, source, enabled:true, edition:{id:'published',revisionId:'target',publishedAt:original.createdAt,kind:'ai_translation',slug:'one',withdrawnAt:null,current:false}});
    expect(stale).toContain('desatualizada');
    expect(stale).toContain('traduzida por IA');
    expect(stale).toContain('Atualizar versão em inglês');
    expect(stale).toContain('Retirar versão em inglês');
    const cancelled = {id:'job',status:'cancelled' as const,errorCode:null};
    const unknown = render({...state, source, enabled:true, job:{...cancelled,retryable:false,usageUnresolved:true}});
    expect(unknown).toContain('pode já ter gerado custo');
    expect(unknown).not.toContain('Tentar novamente');
    const settled = render({...state, source, enabled:true, job:{...cancelled,retryable:true,usageUnresolved:false}});
    expect(settled).toContain('Uma nova tentativa pode usar o orçamento de IA');
    expect(settled).toContain('Tentar novamente');
  });
  it('shows only deliberate editorial recovery for a legacy draft promotion with conflicting live roles', () => {
    const html = renderToStaticMarkup(createElement(PublishedEditionPanel, {
      articleId:'article',onChange:vi.fn(),state:{
        locale:'pt',source:null,enabled:true,edition:null,job:null,sourceConflict:true,
      },
    }));
    expect(html).toContain('Idioma do original publicado');
    expect(html).toContain('Publique o original no idioma atual');
    expect(html).toContain('Retirar todas as versões do blog');
    expect(html).not.toMatch(/Versão em|Retirar versão em|Gerar versão em/);
  });
});
