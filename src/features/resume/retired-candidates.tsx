import 'server-only';

import type { Owner } from '@/features/auth/owner';
import { languageTag } from '@/features/blog/metadata';
import { createClient } from '@/lib/supabase/server';
import { oppositeLocale } from '@/features/translations/direction';
import { ResumeContent } from './resume-content';
import { localizedDraftSchema, resumeLocaleSchema, type LocalizedResume } from './schema';

export async function RetiredResumeCandidates({ owner }: { owner: Owner }) {
  const client = await createClient();
  const { data, error } = await client.from('content_translation_requests').select('id,source_locale,created_at,result')
    .eq('owner_id', owner.id).eq('subject', 'resume').not('result', 'is', null).order('created_at', { ascending: false });
  if (error) return <p className="studio-feedback">Não foi possível carregar as traduções antigas do currículo.</p>;
  if (!data?.length) return null;
  return <details className="studio-edit-details">
    <summary>Traduções antigas do currículo (privado)</summary>
    <p className="studio-feedback">Estas traduções antigas não serão reaplicadas. Você pode consultar e copiar o texto.</p>
    {data.map(({ id, result, source_locale, created_at }) => {
      const source = resumeLocaleSchema.safeParse(source_locale);
      const parsed = localizedDraftSchema.safeParse(result);
      if (!source.success || !parsed.success) return <details key={id} className="studio-inset">
        <summary>Cópia original (dados do arquivo)</summary><pre className="studio-archive-text">{JSON.stringify(result, null, 2)}</pre>
      </details>;
      const locale = oppositeLocale(source.data);
      return <details key={id} className="studio-inset">
        <summary>{locale === 'pt' ? 'Português' : 'Inglês'} · {created_at.slice(0, 10)}</summary>
        <section lang={languageTag(locale)}><ResumeContent locale={locale} content={result as LocalizedResume} /></section>
      </details>;
    })}
  </details>;
}
