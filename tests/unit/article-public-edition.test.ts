import { describe, expect, it } from 'vitest';
import { editionRelation, type PublishedArticle } from '@/features/blog/edition';


const original: PublishedArticle = {
  id:'publication-pt',revisionId:'revision-pt',articleId:'article',locale:'pt',slug:'origem',title:'Original',body:'',
  tags:[],hash:'a'.repeat(64),sourceRevisionId:null,createdAt:'2026-12-15T00:00:00+00:00',
  editionKind:'legacy',translationSourcePublishedAt:null,
};
const translated: PublishedArticle = {
  ...original,id:'publication-en',revisionId:'revision-en',locale:'en',slug:'edition',sourceRevisionId:original.revisionId,
  editionKind:'ai_translation',translationSourcePublishedAt:original.createdAt,
};

describe('historical edition provenance', () => {
  it('uses exact source revision and release timestamp, and distinguishes legacy editions', () => {
    expect(editionRelation(translated, original)).toBe('current');
    expect(editionRelation(original, translated)).toBe('current');
    expect(editionRelation(translated, {...original, revisionId:'new'})).toBe('stale');
    expect(editionRelation(translated, {...original, createdAt:'2026-12-16T00:00:00+00:00'})).toBe('stale');
    expect(editionRelation({...translated, editionKind:'legacy', translationSourcePublishedAt:null}, original)).toBe('current');
    expect(editionRelation(translated, null)).toBe('unavailable');
    expect(editionRelation({...translated, sourceRevisionId: null}, original)).toBe('unrelated');
  });

});
