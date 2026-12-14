'use client';

import type { Locale, Revision, RevisionInput } from '@/features/articles/types';
import { oppositeLocale } from './direction';

export const localeLabel = { pt: 'Português', en: 'Inglês' } satisfies Record<Locale, string>;

export function TranslationPanel({ source, target, editing, disabled, onEdit }: {
  source: Revision;
  target: RevisionInput | null;
  editing: boolean;
  disabled: boolean;
  onEdit: (field: 'title' | 'body', value: string) => void;
}) {
  const locale = oppositeLocale(source.locale);
  return <div className="translation-columns">
    <article className="studio-inset">
      <h3>{localeLabel[source.locale]} · {source.title}</h3>
      <pre className="studio-plain-preview" lang={source.locale}>{source.body}</pre>
    </article>
    <article className="studio-inset">
      <h3>{localeLabel[locale]}</h3>
      {editing && target ? <>
        <label className="studio-field">Título em {localeLabel[locale].toLowerCase()} <input className="studio-control" lang={locale} maxLength={1000} disabled={disabled} value={target.title} onChange={(event) => onEdit('title', event.target.value)} /></label>
        <label className="studio-field">Markdown em {localeLabel[locale].toLowerCase()} <textarea className="studio-control studio-control--code" lang={locale} maxLength={100000} disabled={disabled} rows={18} value={target.body} onChange={(event) => onEdit('body', event.target.value)} /></label>
      </> : target ? <>
        <h4 lang={locale}>{target.title}</h4>
        <p className="studio-meta">Slug: <code>{target.slug}</code></p>
        <pre className="studio-plain-preview" lang={locale}>{target.body}</pre>
      </> : <p>Ainda não há uma tradução.</p>}
    </article>
  </div>;
}
