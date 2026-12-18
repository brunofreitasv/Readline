import { expect, it, vi } from 'vitest';
import { updateResume } from '@/features/resume/actions';
import type { InterfaceLocale } from '@/features/interface-language/locale';

const state = vi.hoisted(() => ({ locale: 'pt' as InterfaceLocale, update: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/security/same-origin', () => ({ isSameOriginRequest: async () => true }));
vi.mock('@/features/interface-language/service', () => ({ getInterfaceLocale: async () => state.locale }));
vi.mock('@/features/resume/service', () => ({ resumeOperation: state.update }));

it.each([
  ['pt', 'Experiência / 1 / Fim: O fim deve ocorrer após o início.'],
  ['en', 'Experience / 1 / End: The end date cannot precede the start date.'],
] as const)('reports the %s validation error without attempting to save', async (locale, message) => {
  state.locale = locale;
  const result = await updateResume({ action: 'save', revision: 2, content: {
    summary: 'Do not modify this text.',
    education: [], skills: [],
    experience: [{ organization: 'Organization', role: 'Engineer', start: '2025-02', end: '2025-01', highlights: [] }],
  } });
  expect(result).toEqual({ ok: false, message });
  expect(state.update).not.toHaveBeenCalled();
});
