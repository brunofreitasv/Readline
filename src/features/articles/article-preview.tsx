'use client';

import { memo, startTransition, useEffect, useRef, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { publicationPreviewStatus } from './article-preview-status';
import { copy } from './editor-copy';

const PREVIEW_IDLE_MS = 100;
type Output = { html: string; failed: boolean };
type Rendered = Output & { body: string; key: string };
export type ArticleRenderState = { key: string; status: 'loading' | 'ready' | 'error' };
const failed = { html: '', failed: true };

export const ArticlePreview = memo(function ArticlePreview({ body, source, locale, enabled = true, mode = 'writing', previewKey = '', onRenderState }: {
  body: string; source: string; locale: string; enabled?: boolean;
  mode?: 'writing' | 'publication'; previewKey?: string; onRenderState?: (state: ArticleRenderState) => void;
}) {
  const labels = copy[useInterfaceLocale()];
  const [rendered, setRendered] = useState<Rendered>({ body: '', key: '', html: '', failed: false });
  const enqueue = useRef<((input: string) => void) | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let worker: Worker | null = null;
    let ready = false;
    let startupTimeout: number | undefined;
    let pending: string | null = null;
    let processing: string | null = null;
    const finish = (output: Output) => {
      const input = processing;
      processing = null;
      if (!active || input === null) return;
      if (pending === null) startTransition(() => setRendered({ body: input, key: previewKey, ...output }));
      pump();
    };
    const renderFallback = (input: string) => {
      void import('@/lib/markdown-renderer').then(({ renderMarkdownHtml }) => {
        if (active) finish({ html: renderMarkdownHtml(input), failed: false });
      }).catch(() => finish(failed));
    };
    function pump() {
      if (!active || (worker && !ready) || processing !== null || pending === null) return;
      const input = pending;
      pending = null;
      processing = input;
      if (!input.trim()) { finish({ html: '', failed: false }); return; }
      if (!worker) { renderFallback(input); return; }
      worker.postMessage(input);
    }
    enqueue.current = input => {
      if (input === processing) { pending = null; return; }
      pending = input;
      pump();
    };

    function disableWorker() {
      window.clearTimeout(startupTimeout);
      worker?.terminate();
      worker = null;
      if (processing !== null && pending === null) pending = processing;
      processing = null;
      pump();
    }
    try {
      worker = new Worker(new URL('./markdown-preview.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<Output | 'ready'>) => {
        if (data === 'ready') {
          ready = true;
          window.clearTimeout(startupTimeout);
          pump();
        } else {
          finish(data);
        }
      };
      worker.onerror = disableWorker;
      startupTimeout = window.setTimeout(disableWorker, 2500);
    } catch {
      disableWorker();
    }

    return () => {
      enqueue.current = null;
      active = false;
      window.clearTimeout(startupTimeout);
      worker?.terminate();
    };
  }, [enabled, previewKey]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => enqueue.current?.(body), PREVIEW_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [body, enabled, previewKey]);

  const status = publicationPreviewStatus(previewKey, body, rendered);
  useEffect(() => {
    if (mode === 'publication' && enabled) onRenderState?.({ key: previewKey, status });
  }, [enabled, mode, onRenderState, previewKey, status]);
  if (mode === 'publication' && status !== 'ready') return null;

  return <div className="studio-article-preview-frame" data-preview-source={source} aria-busy={enabled && body !== rendered.body}>
    {rendered.failed ? <p role="status">{labels.previewFailed}</p>
      : rendered.html ? <article className="markdown studio-article-preview" lang={locale} dangerouslySetInnerHTML={{ __html: rendered.html }} />
      : <>
        <article className="markdown studio-article-preview" lang={locale} />
        <p>{rendered.body.trim() ? labels.previewNoContent : labels.previewEmpty}</p>
      </>}
  </div>;
});
