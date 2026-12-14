import { z } from 'zod';

const text = (max: number, required = false) => z.string().trim()
  .refine((value) => (!required || !!value) && [...value].length <= max, {
    message: required ? `Preencha com até ${max} caracteres.` : `Use até ${max} caracteres.`,
  });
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

const draftLocale = localizedResume(false);
const readyLocale = localizedResume(true);
export const draftSchema = z.strictObject({ pt: draftLocale, en: draftLocale });
export const publishSchema = z.strictObject({ pt: readyLocale, en: readyLocale });

export type LocalizedResume = z.infer<typeof draftLocale>;
export type ResumeDraft = z.infer<typeof draftSchema>;
