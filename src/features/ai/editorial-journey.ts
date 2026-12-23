import type { PhaseRefs, ReviewPhase } from './review-attempts';

export type RevisionKey = { id: string; hash: string };
type Origin = { revisionId: string; jobId: string };
type Status = NonNullable<PhaseRefs[ReviewPhase]>['status'] | 'disabled' | 'unavailable' | 'pending' | 'next';
export type ReviewIntent = { revision: RevisionKey; phase: ReviewPhase; factualAfterEditorial: boolean };
type JourneySnapshot = {
  revision: RevisionKey;
  activeJobId: string | null;
  latestJobId?: string | null;
  linkedEditorialJobId?: string | null;
  phases: PhaseRefs;
  statuses: Record<ReviewPhase, Status>;
  origins: Record<ReviewPhase, Origin | null>;
  factualAfterEditorial: boolean;
};
type Phase = { status: Status; origin: Origin | null; result: 'current' | 'previous' | 'none' };

export function deriveEditorialJourney({ revision, snapshot, pending }: {
  revision: RevisionKey; snapshot: JourneySnapshot | null; pending?: ReviewIntent | null;
}): { reviewActive: boolean; editorial: Phase; factual: Phase } {
  const matches = (key: RevisionKey) => key.id === revision.id && key.hash === revision.hash;
  const reading = snapshot && matches(snapshot.revision) ? snapshot : null;
  const intent = pending && matches(pending.revision) ? pending : null;
  const latestJobId = reading?.latestJobId ?? reading?.activeJobId;
  const phase = (name: ReviewPhase): Phase => {
    const ref = reading?.phases[name];
    const origin = reading?.origins[name] ?? null;
    const main = reading?.statuses[name] ?? 'not_started';
    const next = name === 'factual' && Boolean(intent?.factualAfterEditorial || reading?.factualAfterEditorial);
    const status = intent?.phase === name ? 'queued' : next ? 'next'
      : main === 'pending' && (ref?.status === 'queued' || ref?.status === 'running') ? ref.status : main;
    const current = !next && !intent && status === 'completed' && origin?.revisionId === revision.id
      && origin.jobId === ref?.jobId && (!latestJobId || latestJobId === origin.jobId
        || (name === 'editorial' && reading?.linkedEditorialJobId === origin.jobId));
    return { status, origin, result: current ? 'current' : origin ? 'previous' : 'none' };
  };
  return { reviewActive: Boolean(reading?.activeJobId || intent), editorial: phase('editorial'), factual: phase('factual') };
}
