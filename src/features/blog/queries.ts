import 'server-only';

import type { Locale, Revision } from '@/features/articles/types';
import { createClient } from '@/lib/supabase/server';

const columns = 'id,article_id,locale,title,slug,body,tags,hash,source_pt_revision_id, published_at';

function toRevision(row: Record<string, unknown>): Revision {
  return {
    id: String(row.id), articleId: String(row.article_id), locale: row.locale as Locale,
    title: String(row.title), slug: String(row.slug), body: String(row.body), tags: row.tags as string[],
    hash: String(row.hash), sourcePtRevisionId: row.source_pt_revision_id ? String(row.source_pt_revision_id) : null,
    createdAt: String(row.published_at),
  };
}

export async function getPublished(locale: Locale, slug: string): Promise<Revision | null> {
  if (locale !== 'pt' && locale !== 'en') return null;
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select(columns)
    .eq('locale', locale).eq('slug', slug).is('withdrawn_at', null).maybeSingle();
  if (error || !data) return null;
  return toRevision(data as Record<string, unknown>);
}

export async function listPublished(locale: Locale, tag?: string): Promise<Revision[]> {
  if (locale !== 'pt' && locale !== 'en') return [];
  const supabase = await createClient();
  let query = supabase.from('publications').select(columns).eq('locale', locale)
    .is('withdrawn_at', null).order('published_at', { ascending: false });
  if (tag) query = query.contains('tags', [tag]);
  const { data, error } = await query;
  return error || !data ? [] : data.map((row) => toRevision(row as Record<string, unknown>));
}

export async function getPublishedTranslation(articleId: string, locale: Locale): Promise<Revision | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select(columns)
    .eq('article_id', articleId).eq('locale', locale).is('withdrawn_at', null).maybeSingle();
  return error || !data ? null : toRevision(data as Record<string, unknown>);
}
