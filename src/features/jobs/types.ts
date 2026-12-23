import type { ReviewScope } from '@/features/ai/review-attempts';

export type ArticleJobKind = 'review' | 'translation' | 'adaptation_linkedin' | 'adaptation_substack' | 'linkedin_publish';
export type JobKind = ArticleJobKind | 'content_translation' | 'distribution_preview';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'uncertain';

export const jobStatusLabels = {
  queued: 'Em fila',
  running: 'Em andamento',
  succeeded: 'Concluída',
  failed: 'Falhou',
  cancelled: 'Cancelada',
  uncertain: 'Resultado incerto',
} satisfies Record<JobStatus, string>;

type JobFields = {
  id: string;
  ownerId: string;
  status: JobStatus;
  reviewScope?: ReviewScope;
  reviewFindingId?: string;
  reviewGeneration?: number;
  payload: Record<string, unknown>;
  checkpoint: Record<string, unknown>;
  attempts: number;
  leaseToken: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArticleJob = JobFields & { kind: ArticleJobKind; revisionId: string; contentRequestId?: null };
export type ContentJob = JobFields & { kind: 'content_translation'; revisionId: null; contentRequestId: string };
export type DistributionPreviewJob = JobFields & {
  kind: 'distribution_preview'; revisionId: string; publicationEventId: string; contentRequestId?: null;
};
export type Job = ArticleJob | ContentJob | DistributionPreviewJob;
type Lease = { status: 'running'; leaseToken: string };
export type ArticleLeasedJob = ArticleJob & Lease;
export type ContentLeasedJob = ContentJob & Lease;
export type DistributionPreviewLeasedJob = DistributionPreviewJob & Lease;
export type LeasedJob = ArticleLeasedJob | ContentLeasedJob | DistributionPreviewLeasedJob;
