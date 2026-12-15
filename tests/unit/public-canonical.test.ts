import { expect, it, vi } from 'vitest';
import { defaultPublicSiteProfile } from '@/features/settings/service';
import { aboutOriginal, homepageOriginal, resumeOriginal } from '@/features/blog/section-language';
import { articleMetadata, publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { canonicalSectionHref } from '@/features/blog/archive-params';
import type { PublishedArticle } from '@/features/blog/edition';

vi.mock('@/features/resume/service', () => ({ getPublicResumeRelease: async () => null }));

it('forwards old section queries unchanged, with one canonical PT destination', () => {
  expect(publicSectionPath('resume')).toBe('/pt/resume');
  expect(canonicalSectionHref('/pt/blog', {q:'C++', tag:['SQL','AI'], page:'2', omitted:undefined}))
    .toBe('/pt/blog?q=C%2B%2B&tag=SQL&tag=AI&page=2');
});

it('prefers meaningful PT legacy content and falls back to meaningful EN instead of mixing fields', () => {
  const profile = {...defaultPublicSiteProfile, slogan_en:'Custom English headline', bio_en:'English bio'};
  expect(homepageOriginal(profile)).toEqual({ locale:'en', slogan:'Custom English headline' });
  expect(aboutOriginal(profile).locale).toBe('en');
  expect(aboutOriginal({...profile, bio_pt:'Biografia'}).locale).toBe('pt');
  expect(homepageOriginal({...profile, identity_source_locale:'pt', identity_canonical:{slogan:'Original'}}))
    .toEqual({ locale:'pt', slogan:'Original' });
});

it('renders an explicit CV source, or a meaningful EN legacy snapshot if PT is empty', () => {
  const blank = {summary:'',experience:[],education:[],skills:[]};
  const en = {...blank, summary:'Current English CV'};
  expect(resumeOriginal({ canonicalOnly:true, sourceLocale:'en', content:{en}, publishedAt:'2026-01-01Z' }))
    .toEqual({ locale:'en', content:en });
  expect(resumeOriginal({ canonicalOnly:false, sourceLocale:'pt', content:{pt:blank,en}, publishedAt:'2026-01-01Z' }))
    .toEqual({ locale:'en', content:en });
});

it('honors the recorded EN original in a paired release even when PT is meaningful', () => {
  const blank = {summary:'',experience:[],education:[],skills:[]};
  const pt = {...blank, summary:'Currículo em português'};
  const en = {...blank, summary:'Recorded English original'};
  const release = { canonicalOnly:false as const, sourceLocale:'en' as const, content:{pt,en}, publishedAt:'2026-01-01Z' };
  expect(resumeOriginal(release)).toEqual({ locale:'en', content:en });
  expect(resumeOriginal({...release, content:{pt,en:blank}})).toEqual({ locale:'pt', content:pt });
});

it('preserves the historical permalink without hreflang or indexing', async () => {
  const revision: PublishedArticle = {
    id:'legacy', revisionId:'translated', articleId:'a', locale:'en', title:'Historical article',
    slug:'historical-article', body:'Published copy', tags:[], hash:'a'.repeat(64),
    sourceRevisionId:'original', editionKind:'legacy', translationSourcePublishedAt:null, createdAt:'2026-01-01Z',
  };
  const metadata = await articleMetadata(revision);
  expect(metadata.alternates?.canonical).toMatch(/\/en\/articles\/historical-article$/);
  expect(metadata.alternates?.languages).toBeUndefined();
  expect(metadata.robots).toEqual({index:false});
});

it('advertises only the canonical RSS feed without language alternates', async () => {
  const {alternates} = await sectionMetadata('blog');
  expect(alternates?.types?.['application/rss+xml']).toMatch(/\/pt\/rss\.xml$/);
  expect(alternates?.languages).toBeUndefined();
});
