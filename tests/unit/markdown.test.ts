import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '@/lib/markdown';

describe('renderMarkdown', () => {
  it('sanitizes executable markup and unsafe URLs', async () => {
    const html = await renderMarkdown('<script>alert(1)</script>\n\n[bad](javascript:alert(1))');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('href="javascript:');
  });

  it('keeps fenced code as escaped text', async () => {
    const html = await renderMarkdown('```html\n<script>alert(1)</script>\n```');
    expect(html).toMatch(/(?:&lt;|&#x3c;|&#60;)script(?:&gt;|&#x3e;|>)/i);
    expect(html).not.toContain('<script>');
  });
});
