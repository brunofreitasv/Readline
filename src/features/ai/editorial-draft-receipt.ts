import { z } from 'zod';

export const editorialDraftReceipt = z.object({
  jobId: z.uuid(),
  revisionId: z.uuid(),
  hunks: z.array(z.object({
    id: z.string().min(1).max(400),
    start: z.number().int().min(0).max(100000),
    before: z.string().max(100000),
    after: z.string().max(100000),
  })).max(10),
  revertedIds: z.array(z.string().min(1).max(400)).max(10),
  deferredCount: z.number().int().min(0).max(10),
});

export type EditorialDraftReceipt = z.infer<typeof editorialDraftReceipt>;
