import 'server-only';

import { z } from 'zod';
import { languageTag, localePath } from '@/features/blog/metadata';
import { createClient } from '@/lib/supabase/server';

const snapshotSchema = z.object({
  locale: z.enum(['pt', 'en']), slug: z.string(), title: z.string(), body: z.string(),
  tags: z.array(z.string()), published_at: z.string(), edition_kind: z.enum(['legacy', 'ai_translation']),
});

export async function ArticleEditionArchive({ articleId }: { articleId: string }) {
  const client = await createClient();
  const { data, error } = await client.from('article_edition_archive').select('id,snapshot,archived_at')
    .eq('article_id', articleId).order('archived_at', { ascending: false });
  if (error) return <p className="studio-feedback">Não foi possível carregar o arquivo de edições publicadas.</p>;
  if (!data?.length) return null;
  return <details className="studio-edit-details">
    <summary>Edições publicadas anteriores (privado)</summary>
    <p className="studio-feedback">Consulte e copie o conteúdo exato que já esteve no site. Estas cópias não podem ser republicadas por aqui.</p>
    {data.map(({ id, snapshot, archived_at }) => {
      const archived = snapshotSchema.safeParse(snapshot);
      if (!archived.success) return <details key={id} className="studio-inset">
        <summary>Cópia original (dados do arquivo)</summary><pre className="studio-archive-text">{JSON.stringify(snapshot, null, 2)}</pre>
      </details>;
      const copy = archived.data;
      return <details key={id} className="studio-inset">
        <summary><span lang={languageTag(copy.locale)}>{copy.title}</span> · {copy.locale.toUpperCase()} · {new Date(archived_at).toISOString().slice(0, 10)}</summary>
        <p>{copy.edition_kind === 'ai_translation' ? 'Traduzida por IA' : 'Edição legada'} · <code>{localePath(copy.locale, copy.slug)}</code></p>
        <p>Publicada originalmente em <time dateTime={copy.published_at}>{copy.published_at.slice(0, 10)}</time></p>
        {!!copy.tags.length && <p>{copy.tags.join(', ')}</p>}
        <pre className="studio-archive-text" lang={languageTag(copy.locale)}>{copy.body}</pre>
      </details>;
    })}
  </details>;
}
