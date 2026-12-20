import { z } from 'zod';

export const publicationRequirementsSchema = z.object({
  ids: z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length),
  gap: z.boolean(),
  incomplete: z.boolean().optional(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
});

export type PublicationRequirements = z.infer<typeof publicationRequirementsSchema>;

export function isFactualRisk(finding: { phase: string | null; outcome?: string | null }): boolean {
  return finding.phase === 'factual'
    && (finding.outcome === 'challenged' || finding.outcome === 'mixed' || finding.outcome === 'insufficient');
}
