import { z } from 'zod';

export const publicationEffectsSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  channels: z.array(z.object({
    channelId: z.string().min(1),
    name: z.string().min(1),
    effect: z.enum(['draft', 'queue', 'approve']),
  })).max(30),
});

export type PublicationEffects = z.infer<typeof publicationEffectsSchema>;
