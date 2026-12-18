import 'server-only';

import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from '@/features/articles/studio-copy';
import { z } from 'zod';
import { languageTag, localePath } from '@/features/blog/metadata';
import { createClient } from '@/lib/supabase/server';

const snapshotSchema = z.object({
  locale: z.enum(['pt', 'en']), slug: z.string(), title: z.string(), body: z.string(),
  tags: z.array(z.string()), published_at: z.string(), edition_kind: z.enum(['legacy', 'ai_translation']),
});

export async function ArticleEditionArchive({ articleId }: { articleId: string }) {
  const interfaceLocale = await getInterfaceLocale();
  const labels = copy[interfaceLocale];
  const date = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), { dateStyle: 'short', timeZone: 'UTC' });
  const formattedDate = (value: string) => {
    const parsed = new Date(value);
    return Number.isNaN(parsed.valueOf()) ? value.slice(0, 10) : date.format(parsed);
  };
  const client = await createClient();
  const { data, error } = await client.from('article_edition_archive').select('id,snapshot,archived_at')
    .eq('article_id', articleId).order('archived_at', { ascending: false });
  if (error) return <p className="studio-feedback">{labels.archiveFailed}</p>;
  if (!data?.length) return null;
  return <details className="studio-edit-details">
    <summary>{labels.archiveHeadline}</summary>
    <p className="studio-feedback">{labels.archiveInfo}</p>
    {data.map(({ id, snapshot, archived_at }) => {
      const archived = snapshotSchema.safeParse(snapshot);
      if (!archived.success) return <details key={id} className="studio-inset">
        <summary>{labels.archiveFallback}</summary><pre className="studio-archive-text">{JSON.stringify(snapshot, null, 2)}</pre>
      </details>;
      const copy = archived.data;
      return <details key={id} className="studio-inset">
        <summary><span lang={languageTag(copy.locale)}>{copy.title}</span> · {copy.locale.toUpperCase()} · {formattedDate(archived_at)}</summary>
        <p>{copy.edition_kind === 'ai_translation' ? labels.aiTranslation : labels.legacyEdition} · <code>{localePath(copy.locale, copy.slug)}</code></p>
        <p>{labels.originallyPublished} <time dateTime={copy.published_at}>{formattedDate(copy.published_at)}</time></p>
        {!!copy.tags.length && <p>{copy.tags.join(', ')}</p>}
        <pre className="studio-archive-text" lang={languageTag(copy.locale)}>{copy.body}</pre>
      </details>;
    })}
  </details>;
}
