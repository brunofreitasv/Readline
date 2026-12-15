import 'server-only';
import { cache } from 'react';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import type { Locale } from '@/features/articles/types';
import { draftSchema, localizedDraftSchema, resumeLocaleSchema, type LocalizedResume, type ResumeCommand } from './schema';

const releaseIdentity = {
  revision: z.number().int(), publishedAt: z.iso.datetime({ offset: true }), withdrawnAt: z.string().nullable(),
  sourceLocale: resumeLocaleSchema,
};
const releaseSchema = z.discriminatedUnion('canonicalOnly', [
  z.object({ ...releaseIdentity, canonicalOnly: z.literal(false), content: draftSchema }),
  z.object({ ...releaseIdentity, canonicalOnly: z.literal(true), content: draftSchema.partial() }),
]).refine((release) => !release.canonicalOnly
  || (Object.keys(release.content).length === 1 && release.content[release.sourceLocale] !== undefined));

const studioSchema = z.object({
  content: localizedDraftSchema, revision: z.number().int(), release: releaseSchema.nullable(),
  sourceLocale: resumeLocaleSchema,
  alternate: z.object({ locale: resumeLocaleSchema, content: localizedDraftSchema }).nullable(),
  history: z.array(z.object({
    id: z.uuid(), locale: resumeLocaleSchema, content: localizedDraftSchema, createdAt: z.string(),
  })),
});
export type ResumeStudioState = z.infer<typeof studioSchema>;

export async function getResumeStudio(): Promise<ResumeStudioState> {
  return resumeOperation({ action: 'status' });
}

export async function resumeOperation(command: ResumeCommand): Promise<ResumeStudioState> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('change_resume_v3', {
    p_action: command.action,
    p_revision: 'revision' in command ? command.revision : null,
    p_content: command.action === 'save' ? command.content : null,
    p_locale: 'locale' in command ? command.locale : null,
    p_release_published_at: command.action === 'withdraw' ? command.publishedAt : null,
  });
  if (error) throw new Error(error.message);
  studioSchema.parse(data);
  // Validation must not silently normalize untouched saved or archived text.
  return data as ResumeStudioState;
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
