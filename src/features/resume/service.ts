import 'server-only';
import { cache } from 'react';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import type { Locale } from '@/features/articles/types';
import { draftSchema, localizedDraftSchema, resumeLocaleSchema, type LocalizedResume, type ResumeCommand } from './schema';

// The editor only needs the current draft and publication identity. SQL retains
// the original snapshots and history, but they are not sent to the browser.
const releaseSchema = z.object({
  revision: z.number().int(), publishedAt: z.iso.datetime({ offset: true }), withdrawnAt: z.string().nullable(),
  sourceLocale: resumeLocaleSchema, canonicalOnly: z.boolean(),
});
const studioSchema = z.object({
  content: localizedDraftSchema, revision: z.number().int(), release: releaseSchema.nullable(),
  sourceLocale: resumeLocaleSchema,
});
export type ResumeStudioState = z.infer<typeof studioSchema>;

export async function getResumeStudio(): Promise<ResumeStudioState> {
  return resumeOperation({ action: 'status' });
}

export async function resumeOperation(command: ResumeCommand): Promise<ResumeStudioState> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('change_resume_v4', {
    p_action: command.action,
    p_revision: 'revision' in command ? command.revision : null,
    p_content: command.action === 'save' ? command.content : null,
    p_release_published_at: command.action === 'withdraw' ? command.publishedAt : null,
  });
  if (error) throw new Error(error.message);
  const state = studioSchema.parse(data);
  // Validation must not silently normalize untouched saved draft text.
  return { ...state, content: data.content as LocalizedResume };
}

export type PublicResumeRelease =
  | { canonicalOnly: true; sourceLocale: Locale; content: Partial<Record<Locale, LocalizedResume>>; publishedAt: string }
  | { canonicalOnly: false; sourceLocale: Locale; content: Record<Locale, LocalizedResume>; publishedAt: string };

/** Read only the active frozen snapshot, never the private editor or alternate. */
export const getPublicResumeRelease = cache(async (): Promise<PublicResumeRelease | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from('resume_release').select('content,source_locale,canonical_only,published_at')
    .eq('singleton', true).is('withdrawn_at', null).maybeSingle();
  if (error) throw new Error('RESUME_RELEASE_READ_FAILED');
  if (!data) return null;
  const sourceLocale = resumeLocaleSchema.parse(data.source_locale);
  const publishedAt = z.string().parse(data.published_at);
  if (!data.canonical_only) {
    return { canonicalOnly: false, sourceLocale, content: draftSchema.parse(data.content), publishedAt };
  }
  return {
    canonicalOnly: true, sourceLocale, publishedAt,
    content: { [sourceLocale]: localizedDraftSchema.parse(data.content?.[sourceLocale]) },
  };
});
