import type { LocalizedResume } from './schema';
import type { ResumeStudioState } from './service';

export function reconcileResumeWithdrawal(
  previous: ResumeStudioState, draft: LocalizedResume, updated: ResumeStudioState,
): { state: ResumeStudioState; draft: LocalizedResume; conflict: boolean } {
  const dirty = JSON.stringify(draft) !== JSON.stringify(previous.content);
  const stale = previous.revision !== updated.revision || previous.sourceLocale !== updated.sourceLocale;
  // A withdrawal only targeted the public snapshot. Never grant the retained
  // local bytes a new server revision (or attach them to a different language).
  if (dirty && stale) return { state: { ...previous, release: updated.release }, draft, conflict: true };
  return { state: updated, draft: dirty ? draft : updated.content, conflict: false };
}
