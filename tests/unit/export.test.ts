import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelVersion } from '../../src/features/channels/types';

const { getChannelVersion } = vi.hoisted(() => ({ getChannelVersion: vi.fn() }));
vi.mock('../../src/features/channels/service', () => ({ getChannelVersion }));

import { exportVersion } from '../../src/features/channels/export';

const version = (overrides: Partial<ChannelVersion> = {}): ChannelVersion => ({
  id: 'version-1', revisionId: 'revision-1', locale: 'pt', channel: 'substack',
  body: 'Artigo adaptado.', hash: 'a'.repeat(64), blogUrl: 'https://example.com/pt/artigos/exemplo',
  createdAt: '2026-11-28T00:00:00Z', ...overrides,
});

describe('channel export', () => {
  beforeEach(() => getChannelVersion.mockReset());

  it('adds one canonical locale-aware attribution to Markdown', async () => {
    getChannelVersion.mockResolvedValue(version({ body: 'Artigo adaptado.' }));
    const exported = await exportVersion({ id: 'owner-1' }, 'version-1', 'md');
    expect(exported).toBe('Leia o original no blog: [artigo original](<https://example.com/pt/artigos/exemplo>)\n\nArtigo adaptado.');
    expect(exported.match(/https:\/\/example\.com\/pt\/artigos\/exemplo/g)).toHaveLength(1);
  });

  it('uses the English publication URL and label for English exports', async () => {
    getChannelVersion.mockResolvedValue(version({ locale: 'en', body: 'Adapted article.', blogUrl: 'https://example.com/en/articles/sample' }));
    const exported = await exportVersion({ id: 'owner-1' }, 'version-1', 'md');
    expect(exported).toContain('Read the original on the blog: [original article](<https://example.com/en/articles/sample>)');
  });

  it('renders a maximum-size body and appends escaped canonical HTML attribution', async () => {
    const largeBody = `# Article\n\n${'x'.repeat(99_989)}`;
    getChannelVersion.mockResolvedValue(version({ body: largeBody }));
    const exported = await exportVersion({ id: 'owner-1' }, 'version-1', 'html');
    expect(exported).toContain(`<a href="https://example.com/pt/artigos/exemplo">Leia o original no blog</a>`);
    expect(exported).toContain('x'.repeat(100));
  });

  it('keeps Markdown content sanitized in HTML exports', async () => {
    getChannelVersion.mockResolvedValue(version({ body: '<script>alert(1)</script>\n\nTexto [seguro](javascript:alert(1))' }));
    const exported = await exportVersion({ id: 'owner-1' }, 'version-1', 'html');
    expect(exported).not.toContain('<script>');
    expect(exported).not.toContain('href="javascript:');
  });

  it('places attribution outside an unclosed Markdown fence without removing code', async () => {
    const codeBody = `Example:\n\n\`\`\`text\n${version().blogUrl}`;
    getChannelVersion.mockResolvedValue(version({ body: codeBody }));
    const exported = await exportVersion({ id: 'owner-1' }, 'version-1', 'md');
    const attribution = `Leia o original no blog: [artigo original](<${version().blogUrl}>)\n\n`;
    expect(exported).toBe(`${attribution}${codeBody}`);
  });
});
