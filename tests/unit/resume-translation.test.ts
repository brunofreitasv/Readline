import { expect, test } from 'vitest';
import { archivedResumeForManualEdit, localizedDraftSchema, localizedPublishSchema, resumePairCompatible } from '@/features/resume/schema';

const original = {
  summary: 'Engineering systems',
  experience: [
    { role: 'Lead', organization: 'Fixture', start: '2024-01', highlights: ['Built tools'] },
    { role: 'Engineer', organization: 'Fixture', start: '2022-01', end: '2023-12', highlights: [] },
  ],
  education: [{ qualification: 'Degree', institution: 'Fixture University', end: '2021-12' }],
  skills: [{ label: 'Languages', skills: ['C#', 'C#', 'SQL'] }],
};
const translated = {
  ...original, summary: 'Engenharia de sistemas',
  experience: [{ ...original.experience[0], role: 'Líder', highlights: ['Criei ferramentas'] }, original.experience[1]],
  education: [{ ...original.education[0], qualification: 'Graduação' }],
  skills: [{ ...original.skills[0], label: 'Linguagens' }],
};

test('reviewable translations preserve ordered invariant values across repeated names and skills', () => {
  expect(resumePairCompatible(original, translated)).toBe(true);
  expect(resumePairCompatible(translated, original)).toBe(true);
  for (const target of [
    { ...translated, experience: [...translated.experience].reverse() },
    { ...translated, experience: translated.experience.slice(0, 1) },
    { ...translated, experience: [{ ...translated.experience[0], end: '2024-01' }, translated.experience[1]] },
    { ...translated, experience: [{ ...translated.experience[0], start: '2024-02' }, translated.experience[1]] },
    { ...translated, experience: [{ ...translated.experience[0], organization: 'Fixture ' }, translated.experience[1]] },
    { ...translated, experience: [{ ...translated.experience[0], highlights: [] }, translated.experience[1]] },
    { ...translated, education: [{ ...translated.education[0], institution: 'Other' }] },
    { ...translated, skills: [{ ...translated.skills[0], skills: ['C#', 'SQL', 'C#'] }] },
    { ...translated, summary: '' },
  ]) expect(resumePairCompatible(original, target)).toBe(false);
});

test('localized draft bounds are strict even without a publication-ready summary', () => {
  expect(localizedDraftSchema.safeParse({ ...original, summary: '' }).success).toBe(true);
  expect(localizedPublishSchema.safeParse({ ...original, summary: '' }).success).toBe(false);
  expect(localizedDraftSchema.safeParse({ ...original, extra: 'invented' }).success).toBe(false);
  expect(localizedDraftSchema.safeParse({ ...original, summary: 'x'.repeat(1201) }).success).toBe(false);
  expect(localizedPublishSchema.safeParse({ ...original, summary: 'x'.repeat(1200) + ' ' }).success).toBe(false);
});

test('archived text can become an unsaved manual translation only for the matching language and structure', () => {
  expect(archivedResumeForManualEdit('en', original, { locale: 'pt', content: translated })).toEqual(translated);
  expect(archivedResumeForManualEdit('pt', original, { locale: 'pt', content: translated })).toBeNull();
  expect(archivedResumeForManualEdit('en', original, {
    locale: 'pt', content: { ...translated, experience: [] },
  })).toBeNull();
});
