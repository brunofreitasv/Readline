import { z } from 'zod';
import type { Locale } from '@/features/articles/types';
import { oppositeLocale } from '@/features/translations/direction';

const text = (max: number, required = false) => z.string()
  .refine((value) => [...value].length <= max, { message: `Use até ${max} caracteres.` })
  .trim()
  .refine((value) => !required || !!value, { message: `Preencha com até ${max} caracteres.` });
const month = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, 'Use o formato AAAA-MM.');
const chronological = ({ start, end }: { start?: string; end?: string }) => !start || !end || start <= end;

export const resumeLimits = { experience: 30, education: 20, skills: 15, lines: 12 };

function localizedResume(ready: boolean) {
  const label = text(160, ready);
  const start = ready ? month : z.union([month, z.literal('')]);
  const experience = z.strictObject({
    role: label, organization: label, start, end: month.optional(), highlights: z.array(text(300, true)).max(resumeLimits.lines),
  }).refine(chronological, { message: 'O fim deve ocorrer após o início.', path: ['end'] });
  const education = z.strictObject({
    qualification: label, institution: label, start: month.optional(), end: month.optional(),
  }).refine(chronological, { message: 'O fim deve ocorrer após o início.', path: ['end'] });
  const skills = z.strictObject({
    label, skills: z.array(text(160, true)).min(ready ? 1 : 0).max(resumeLimits.lines),
  });
  return z.strictObject({
    summary: text(1200, ready), experience: z.array(experience).max(resumeLimits.experience),
    education: z.array(education).max(resumeLimits.education), skills: z.array(skills).max(resumeLimits.skills),
  });
}

export const localizedResumeDraftSchema = localizedResume(false);
const readyLocale = localizedResume(true);
export const draftSchema = z.strictObject({ pt: localizedResumeDraftSchema, en: localizedResumeDraftSchema });
export const publishSchema = z.strictObject({ pt: readyLocale, en: readyLocale });

export type LocalizedResume = z.infer<typeof localizedResumeDraftSchema>;
export type ResumeDraft = z.infer<typeof draftSchema>;

export const localizedDraftSchema = localizedResumeDraftSchema;
export const localizedPublishSchema = readyLocale;

export function resumePairCompatible(source: LocalizedResume, target: LocalizedResume): boolean {
  if (!localizedPublishSchema.safeParse(source).success || !localizedPublishSchema.safeParse(target).success) return false;
  // Compare the original values rather than trimmed schema results: details
  // copied from the original must survive exactly, in their original order.
  const invariants = (value: LocalizedResume) => [
    value.experience.map((entry) => [entry.organization, entry.start, entry.end, entry.highlights.length]),
    value.education.map((entry) => [entry.institution, entry.start, entry.end]),
    value.skills.map((entry) => entry.skills),
  ];
  return JSON.stringify(invariants(source)) === JSON.stringify(invariants(target));
}

export function archivedResumeForManualEdit(
  sourceLocale: Locale, source: LocalizedResume, entry: { locale: Locale; content: LocalizedResume },
): LocalizedResume | null {
  return oppositeLocale(sourceLocale) === entry.locale && resumePairCompatible(source, entry.content) ? entry.content : null;
}

const actionRevision = z.number().int().min(0).max(2_147_483_647);
export const resumeLocaleSchema = z.enum(['pt', 'en']);
export const resumeCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('save'), revision: actionRevision, locale: resumeLocaleSchema, content: localizedDraftSchema }),
  z.strictObject({ action: z.literal('choose_language'), revision: actionRevision, locale: resumeLocaleSchema }),
  z.strictObject({ action: z.literal('publish'), revision: actionRevision }),
  z.strictObject({ action: z.literal('discard'), revision: actionRevision }),
  z.strictObject({ action: z.literal('withdraw'), revision: actionRevision, publishedAt: z.iso.datetime({ offset: true }) }),
]);
export type ResumeCommand = z.infer<typeof resumeCommandSchema>;
