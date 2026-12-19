'use client';

import { useEffect, useState } from 'react';
import { renderMarkdownAction } from './actions';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { copy } from './editor-copy';

export function ArticlePreview({ body, source, locale }: { body: string; source: string; locale: string }) {
  const labels = copy[useInterfaceLocale()];
  const [result, setResult] = useState<{ body: string; html: string; failed: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    void renderMarkdownAction(body).then(html => { if (active) setResult({ body, html, failed: false }); })
      .catch(() => { if (active) setResult({ body, html: '', failed: true }); });
    return () => { active = false; };
  }, [body]);
  const current = result?.body === body ? result : null;
  return <div className="studio-article-preview-frame" data-preview-source={source}>
    {current?.failed ? <p role="status">{labels.previewFailed}</p>
      : <article className="markdown studio-article-preview" lang={locale} dangerouslySetInnerHTML={{ __html: current?.html ?? '' }} />}
  </div>;
}
