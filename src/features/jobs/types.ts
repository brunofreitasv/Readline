export type JobKind = 'review' | 'translation' | 'adaptation_linkedin' | 'adaptation_substack' | 'linkedin_publish';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'uncertain';

export type Job = {
  id: string;
  ownerId: string;
  revisionId: string;
  kind: JobKind;
  status: JobStatus;
  payload: Record<string, unknown>;
  checkpoint: Record<string, unknown>;
  attempts: number;
  leaseToken: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LeasedJob = Job & { status: 'running'; leaseToken: string };
