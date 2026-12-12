import 'server-only';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import type { Locale } from '@/features/articles/types';
import { draftSchema, type ResumeDraft } from './schema';

const releaseSchema = z.object({
  revision: z.number().int(), publishedAt: z.string(), withdrawnAt: z.string().nullable(),
});
const studioSchema = z.object({
  content: draftSchema, revision: z.number().int(), reviewed: z.boolean(), release: releaseSchema.nullable(),
});
export type ResumeStudioState = z.infer<typeof studioSchema>;
export type ResumeAction = 'save' | 'discard' | 'review' | 'publish' | 'withdraw';

export async function getResumeStudio(): Promise<ResumeStudioState> {
  return (await resumeOperation('status', 0)).state;
}

export async function resumeOperation(action: ResumeAction | 'status', revision: number, content?: ResumeDraft) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('change_resume', {
    p_action: action, p_revision: revision, p_content: content ?? null,
  });
  if (error) throw new Error(error.message);
  return { state: studioSchema.parse(data) };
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
