export type ListStatusInput = { working: boolean; headId: string | null; liveId: string | null; activeReviewId: string | null };
export type ListStatus = { base: 'draft' | 'published' | 'changed'; reviewing: boolean };

export function listStatus(state: ListStatusInput): ListStatus {
  const base = state.liveId === null ? 'draft' : state.headId === state.liveId && !state.working ? 'published' : 'changed';
  return { base, reviewing: !state.working && state.headId !== null && state.activeReviewId === state.headId };
}
