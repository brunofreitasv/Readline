import 'server-only';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import type { Locale } from '@/features/articles/types';
import { draftSchema, localizedDraftSchema, type LocalizedResume } from './schema';

const releaseSchema = z.object({
  revision: z.number().int(), publishedAt: z.string(), withdrawnAt: z.string().nullable(),
});
const studioSchema = z.object({
  content: draftSchema, revision: z.number().int(), reviewed: z.boolean(), release: releaseSchema.nullable(),
  sourceLocale: z.enum(['pt', 'en']), sourceVersion: z.number().int(),
  translationSourceVersion: z.number().int().nullable(), activeRequestId: z.uuid().nullable(),
  preparationStatus: z.enum(['missing', 'stale', 'needs_confirmation', 'queued', 'running', 'ready', 'failed']),
  preparedCandidate: localizedDraftSchema.nullable(), preparationError: z.string().nullable(),
  history: z.array(z.object({
    id: z.uuid(), locale: z.enum(['pt', 'en']), content: localizedDraftSchema, createdAt: z.string(),
  })),
});
export type ResumeStudioState = z.infer<typeof studioSchema>;
export type ResumeAction = 'status' | 'save_source' | 'promote' | 'prepare' | 'apply_candidate'
  | 'save_target' | 'review' | 'publish' | 'discard' | 'withdraw';

export type ResumeInput =
  | { type: 'save_source' | 'save_target'; content: LocalizedResume; locale: Locale }
  | { type: 'promote'; locale: Locale }
  | { type: 'prepare'; replaceTarget?: boolean; requestId?: string }
  | { type: 'apply_candidate'; requestId: string };

export async function getResumeStudio(): Promise<ResumeStudioState> {
  return (await resumeOperation('status', 0)).state;
}

export async function resumeOperation(action: ResumeAction, revision: number, input?: ResumeInput) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('change_resume_v2', {
    p_action: action, p_revision: revision,
    p_content: input && 'content' in input ? input.content : null,
    p_source_locale: input && 'locale' in input ? input.locale : null,
    p_request_id: input && 'requestId' in input ? input.requestId ?? null : null,
    p_replace_target: input?.type === 'prepare' ? input.replaceTarget === true : false,
  });
  if (error) throw new Error(error.message);
  const state = studioSchema.parse(data);
  // Validate via Zod without rewriting exact copied values in older drafts.
  const raw = data as ResumeStudioState;
  return { state: { ...state, content: raw.content, preparedCandidate: raw.preparedCandidate, history: raw.history } };
}

export async function getPublicResume(locale: Locale) {
  const supabase = await createClient();
  const selection = locale === 'pt' ? 'content:content->pt' : 'content:content->en';
  const { data, error } = await supabase.from('resume_release').select(selection)
    .eq('singleton', true).is('withdrawn_at', null).maybeSingle();
  if (error) throw new Error('RESUME_RELEASE_READ_FAILED');
  return data ? draftSchema.shape[locale].parse(data.content) : null;
}

export async function getPublicResumeTimestamp(): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('resume_release').select('published_at')
    .eq('singleton', true).is('withdrawn_at', null).maybeSingle();
  if (error) throw new Error('RESUME_RELEASE_READ_FAILED');
  return data?.published_at ?? null;
}
