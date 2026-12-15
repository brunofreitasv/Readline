import { describe, expect, it } from 'vitest';
import published from '../../automation/n8n/fixtures/article-published.json';
import updated from '../../automation/n8n/fixtures/article-updated.json';
import { parsePublicationEvent } from '@/features/distribution/event-schema';

describe('publication event v1', () => {
  it('preserves exact first-publish and update snapshots', () => {
    expect(parsePublicationEvent(published, 'https://public.example/')).toEqual(published);
    expect(parsePublicationEvent(updated)).toEqual(updated);
    expect(updated.articleId).toBe(published.articleId);
    expect(updated.eventId).not.toBe(published.eventId);
    expect(updated.publicationId).toBe(published.publicationId);
    expect(updated.revisionId).not.toBe(published.revisionId);
    expect(updated.contentHash).not.toBe(published.contentHash);
    expect([published.publicationVersion, updated.publicationVersion]).toEqual([1, 2]);
  });

  it('accepts the English original route and an explicitly supplied same-origin raster image', () => {
    const event = { ...published, locale: 'en',
      canonicalUrl: 'https://public.example/en/articles/miniature-garden',
      imageUrl: 'https://public.example/images/miniature-garden.webp' };
    expect(parsePublicationEvent(event)).toEqual(event);
  });

  it('accepts the exact Markdown limit without trimming', () => {
    const bodyMarkdown = ' '.repeat(99_999) + '\n';
    expect(parsePublicationEvent({ ...published, bodyMarkdown }).bodyMarkdown).toBe(bodyMarkdown);
  });

  it('matches the database character bound for Unicode text', () => {
    const title = '🌱'.repeat(1_000);
    const bodyMarkdown = '🌱'.repeat(100_000);
    expect(parsePublicationEvent({ ...published, title, bodyMarkdown })).toMatchObject({ title, bodyMarkdown });
    expect(() => parsePublicationEvent({ ...published, title: title + '🌱' })).toThrow();
    expect(() => parsePublicationEvent({ ...published, bodyMarkdown: bodyMarkdown + '🌱' })).toThrow();
  });

  it.each([
    { schemaVersion: 2 }, { schemaVersion: '1' }, { eventType: 'article.withdrawn' },
    { eventId: 'not-a-uuid' }, { articleId: '' }, { publicationId: 2 }, { revisionId: 'draft' },
    { publicationVersion: 0 }, { publicationVersion: 1.1 }, { publishedAt: '2026-12-15' },
    { contentHash: 'AA'.repeat(32) }, { contentHash: 'aa'.repeat(31) }, { contentHash: 'aa'.repeat(32) + '\n' },
    { title: '  ' }, { bodyMarkdown: 'a'.repeat(100_001) }, { tags: [null] },
    { tags: Array(101).fill('ok') }, { locale: 'es' },
    { ownerId: published.articleId }, { draft: { body: 'private' } }, { reviewNotes: [] },
    { imageUrl: undefined }, { imageUrl: 'https://elsewhere.example/logo.png' },
    { imageUrl: 'https://public.example/redirect?to=https://elsewhere.example/logo.png' },
    { imageUrl: 'https://public.example/logo.svg' },
    { canonicalUrl: 'http://public.example/pt/artigos/original' },
    { canonicalUrl: 'https://owner@public.example/pt/artigos/original' },
    { canonicalUrl: 'https://public.example/en/articles/original' },
    { canonicalUrl: 'https://public.example/pt/blog/original' },
    { canonicalUrl: 'https://public.example/pt/artigos/' + 'a'.repeat(201) },
    { canonicalUrl: 'https://public.example/pt/artigos/UPPER' },
    { canonicalUrl: 'https://public.example/pt/artigos/with--hyphen' },
    { canonicalUrl: 'https://public.example/pt/artigos/folder%2Ffile' },
    { canonicalUrl: 'https://public.example/pt/artigos/folder%5Cfile' },
    { canonicalUrl: 'https://public.example/pt/artigos/%2E%2E' },
    { canonicalUrl: 'https://public.example/pt/artigos/%252F' },
    { canonicalUrl: 'https://public.example/pt/artigos/%6friginal' },
    { canonicalUrl: 'https://public.example/pt/artigos/original/' },
    { canonicalUrl: 'https://public.example/pt/artigos/original?' },
    { canonicalUrl: 'https://public.example/pt/artigos/original#section' },
    { canonicalUrl: 'https://public.example/nope/../pt/artigos/original' },
  ])('rejects an invalid or unrecognized field %#', (patch) => {
    expect(() => parsePublicationEvent({ ...published, ...patch })).toThrow();
  });

  it.each(['https://public.example.evil.example', 'http://public.example',
    'https://public.example/pt', 'https://a@public.example', 'invalid'])(
    'fails closed for a mismatched or invalid configured origin: %s', (origin) => {
      expect(() => parsePublicationEvent(published, origin)).toThrow();
    },
  );
});
