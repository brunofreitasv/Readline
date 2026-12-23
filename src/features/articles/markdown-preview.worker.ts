import { renderMarkdownHtml } from '@/lib/markdown-renderer';

self.addEventListener('message', ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage({ html: renderMarkdownHtml(data), failed: false });
  } catch {
    self.postMessage({ html: '', failed: true });
  }
});

self.postMessage('ready');
