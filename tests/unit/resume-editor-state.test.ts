import { expect, it } from 'vitest';
import { reconcileResumeWithdrawal } from '@/features/resume/editor-state';
import type { ResumeStudioState } from '@/features/resume/service';

const cv = (summary: string) => ({ summary, experience: [], education: [], skills: [] });
const english = cv('Original text');
const portuguese = cv('Edição na outra aba');
const live = { revision: 2, publishedAt: '2026-12-15T00:00:00Z', withdrawnAt: null, sourceLocale: 'en' as const,
  canonicalOnly: true as const, content: { en: english } };
const tabA: ResumeStudioState = {
  content: english, revision: 3, sourceLocale: 'en', alternate: null, history: [], release: live,
};
const tabB: ResumeStudioState = {
  ...tabA, content: portuguese, revision: 5, sourceLocale: 'pt', alternate: { locale: 'en', content: english },
  release: { ...live, withdrawnAt: '2026-12-15T00:01:00Z' },
};

it('adopts a newer draft and locale if the withdrawing tab is clean', () => {
  expect(reconcileResumeWithdrawal(tabA, english, tabB)).toEqual({ state: tabB, draft: portuguese, conflict: false });
});

it('does not turn stale dirty English bytes into a save at the new Portuguese revision', () => {
  const local = cv('  Draft still in tab A\nwith spacing  ');
  const result = reconcileResumeWithdrawal(tabA, local, tabB);
  expect(result).toEqual({ state: { ...tabA, release: tabB.release }, draft: local, conflict: true });
  expect(result.draft).toBe(local);
});

it('preserves a dirty draft but keeps editing when its revision and locale are still current', () => {
  const local = cv('Private edit in tab A');
  const server = { ...tabA, release: tabB.release };
  expect(reconcileResumeWithdrawal(tabA, local, server)).toEqual({ state: server, draft: local, conflict: false });
});
