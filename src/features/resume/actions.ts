'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireOwner } from '@/features/auth/owner';
import { localizedDraftSchema, localizedPublishSchema } from './schema';
import { getResumeStudio, resumeOperation, type ResumeAction, type ResumeInput, type ResumeStudioState } from './service';

type Result = { ok: true; state: ResumeStudioState } | { ok: false; message: string };

const allowed = new Set<ResumeAction>(['status', 'save_source', 'promote', 'prepare', 'apply_candidate',
  'save_target', 'review', 'publish', 'discard', 'withdraw']);
const errors: Record<string, string> = {
  STALE: 'O currículo mudou em outra sessão. Recarregue o editor e confira a versão atual.',
  INVALID_RESUME: 'Confira os campos obrigatórios e mantenha a estrutura e os dados do original na tradução.',
  REVIEW_REQUIRED: 'Prepare e confirme a revisão da tradução atual antes de publicar.',
  WITHDRAWN: 'Esta versão foi retirada. Salve um novo rascunho e confirme a revisão antes de publicar novamente.',
  UNAUTHORIZED: 'Apenas o proprietário tem acesso a esta ação.',
};

const locale = z.enum(['pt', 'en']);
const inputs = {
  save_source: z.strictObject({ type: z.literal('save_source'), locale, content: localizedDraftSchema }),
  save_target: z.strictObject({ type: z.literal('save_target'), locale, content: localizedPublishSchema }),
  promote: z.strictObject({ type: z.literal('promote'), locale }),
  prepare: z.strictObject({ type: z.literal('prepare'), requestId: z.uuid().optional(), replaceTarget: z.boolean().optional() }).optional(),
  apply_candidate: z.strictObject({ type: z.literal('apply_candidate'), requestId: z.uuid() }),
};
const fields: Record<string, string> = {
  summary: 'Resumo profissional', experience: 'Experiência', education: 'Formação', skills: 'Competências',
  role: 'Cargo', organization: 'Organização', start: 'Início', end: 'Fim', highlights: 'Destaques',
  qualification: 'Qualificação', institution: 'Instituição', label: 'Nome do grupo',
};

export async function updateResume(action: ResumeAction, revision: number, input?: ResumeInput): Promise<Result> {
  await requireOwner();
  if (!allowed.has(action) || !Number.isSafeInteger(revision) || revision < 0 || revision > 2_147_483_647) {
    return { ok: false, message: 'Ação ou versão inválida. Recarregue o editor.' };
  }
  const schema = action in inputs ? inputs[action as keyof typeof inputs] : z.undefined();
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue.path.filter((part) => part !== 'content')
      .map((part) => typeof part === 'number' ? String(part + 1) : fields[String(part)]).filter(Boolean).join(' / ');
    return { ok: false, message: location ? `${location}: ${issue.message}` : errors.INVALID_RESUME };
  }
  try {
    if (action === 'status') return { ok: true, state: await getResumeStudio() };
    // Target organization, institution, dates and skills must be sent exactly as stored.
    const { state } = await resumeOperation(action, revision, action === 'save_target' ? input : parsed.data);
    if (action === 'publish' || action === 'withdraw') {
      revalidatePath('/pt/resume');
      revalidatePath('/en/resume');
      revalidatePath('/sitemap.xml');
    }
    return { ok: true, state };
  } catch (error) {
    return { ok: false, message: (error instanceof Error ? errors[error.message] : undefined)
      ?? 'Não foi possível atualizar o currículo. Tente novamente.' };
  }
}
