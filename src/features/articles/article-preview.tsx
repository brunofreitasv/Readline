'use client';

import { useDeferredValue, useMemo } from 'react';
import { renderMarkdownHtml } from '@/lib/markdown-renderer';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { copy } from './editor-copy';

export function ArticlePreview({ body, source, locale }: { body: string; source: string; locale: string }) {
  const labels = copy[useInterfaceLocale()];
  const deferredBody = useDeferredValue(body);
  const rendered = useMemo(() => {
    try {
      return { html: renderMarkdownHtml(deferredBody), failed: false };
    } catch {
      return { html: '', failed: true };
    }
  }, [deferredBody]);
  return <div className="studio-article-preview-frame" data-preview-source={source} aria-busy={body !== deferredBody}>
    {rendered.failed ? <p role="status">{labels.previewFailed}</p>
      : rendered.html ? <article className="markdown studio-article-preview" lang={locale} dangerouslySetInnerHTML={{ __html: rendered.html }} />
      : <>
        <article className="markdown studio-article-preview" lang={locale} />
        <p>{deferredBody.trim() ? labels.previewNoContent : labels.previewEmpty}</p>
      </>}
  </div>;
}
