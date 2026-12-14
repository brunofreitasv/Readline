import { z } from 'zod';
import type { Locale } from '@/features/articles/types';
import { localizedResumeDraftSchema, type LocalizedResume } from '@/features/resume/schema';
import { TranslationError } from './integrity';

export type ContentSubject = 'resume' | 'profile' | 'identity';
export type ContentSourceBySubject = {
  resume: LocalizedResume;
  profile: { title: string; bio: string };
  identity: { slogan: string };
};
export type ContentTranslationRequest<S extends ContentSubject = ContentSubject> = {
  id: string;
  ownerId: string;
  subject: S;
  sourceLocale: Locale;
  sourceVersion: number;
  expectedDraftRevision: number;
  source: ContentSourceBySubject[S];
  invalidatedAt: string | null;
  result: ContentSourceBySubject[S] | null;
};

const sourceSchema = {
  resume: localizedResumeDraftSchema,
  profile: z.strictObject({ title: z.string().max(100), bio: z.string().max(3000) }),
  identity: z.strictObject({ slogan: z.string().max(160).refine((s) => !/[\r\n]/.test(s)) }),
} satisfies { [S in ContentSubject]: z.ZodType<ContentSourceBySubject[S]> };

export function parseContentSource<S extends ContentSubject>(subject: S, input: unknown): ContentSourceBySubject[S] {
  // Validate, but do not normalize immutable strings or optional date keys.
  if (!sourceSchema[subject].safeParse(input).success) throw new TranslationError('TRANSLATION_INTEGRITY');
  return input as ContentSourceBySubject[S];
}

export type ResumeTranslationPath = 'summary' | `experience.${number}.role` | `experience.${number}.highlights.${number}`
  | `education.${number}.qualification` | `skills.${number}.label`;
export type TranslationPath = ResumeTranslationPath | 'title' | 'bio' | 'slogan';
export type TranslationField = { path: TranslationPath; text: string };
const field = (path: TranslationPath, text: string): TranslationField => ({ path, text });
const answerSchema = z.array(z.strictObject({ path: z.string().max(80), text: z.string().max(16000) })).max(426);

export function toTranslationFields<S extends ContentSubject>(subject: S, source: ContentSourceBySubject[S]): TranslationField[] {
  parseContentSource(subject, source);
  if (subject === 'profile') {
    const profile = source as ContentSourceBySubject['profile'];
    return [field('title', profile.title), field('bio', profile.bio)];
  }
  if (subject === 'identity') return [field('slogan', (source as ContentSourceBySubject['identity']).slogan)];
  const resume = source as LocalizedResume;
  return [field('summary', resume.summary),
    ...resume.experience.flatMap((e, index) => [field(`experience.${index}.role`, e.role),
      ...e.highlights.map((text, line) => field(`experience.${index}.highlights.${line}`, text))]),
    ...resume.education.map((e, index) => field(`education.${index}.qualification`, e.qualification)),
    ...resume.skills.map((e, index) => field(`skills.${index}.label`, e.label))];
}

export function validateTranslationFields(expected: TranslationField[], answer: unknown): TranslationField[] {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success || parsed.data.length !== expected.length || parsed.data.some(({ path, text }, index) => {
    const previous = expected[index];
    return path !== previous.path || (previous.text.trim() ? !text.trim() : text !== previous.text);
  })) throw new TranslationError('TRANSLATION_INTEGRITY');
  return parsed.data.map(({ text }, index) => field(expected[index].path, text));
}

export function applyTranslationFields<S extends ContentSubject>(subject: S, source: ContentSourceBySubject[S], answer: unknown): ContentSourceBySubject[S] {
  const fields = validateTranslationFields(toTranslationFields(subject, source), answer);
  const translations = new Map(fields.map(({ path, text }) => [path, text]));
  const at = (path: TranslationPath) => translations.get(path)!;
  let target: ContentSourceBySubject[ContentSubject];
  if (subject === 'identity') target = { slogan: at('slogan') };
  else if (subject === 'profile') target = { title: at('title'), bio: at('bio') };
  else {
    const resume = source as LocalizedResume;
    target = {
      summary: at('summary'),
      experience: resume.experience.map((entry, i) => ({
        ...entry, role: at(`experience.${i}.role`), highlights: entry.highlights.map((_, j) => at(`experience.${i}.highlights.${j}`)),
      })),
      education: resume.education.map((entry, i) => ({ ...entry, qualification: at(`education.${i}.qualification`) })),
      skills: resume.skills.map((entry, i) => ({ ...entry, label: at(`skills.${i}.label`) })),
    };
  }
  return parseContentSource(subject, target);
}
