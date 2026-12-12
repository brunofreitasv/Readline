'use server';

import { revalidatePath } from 'next/cache';
import { requireOwner } from '@/features/auth/owner';
import { draftSchema, publishSchema } from './schema';
import { getResumeStudio, resumeOperation, type ResumeAction, type ResumeStudioState } from './service';

type Result = { ok: true; state: ResumeStudioState } | { ok: false; message: string };

const allowed = new Set<ResumeAction>(['save', 'discard', 'review', 'publish', 'withdraw']);
const errors: Record<string, string> = {
  STALE: 'O currículo mudou em outra sessão. Recarregue o editor e confira a versão atual.',
  INVALID_RESUME: 'Preencha os resumos nos dois idiomas e corrija os campos inválidos antes de publicar.',
  REVIEW_REQUIRED: 'Confirme a revisão do inglês com base no rascunho atual em português.',
  WITHDRAWN: 'Esta versão foi retirada. Salve um novo rascunho e confirme a revisão antes de publicar novamente.',
  UNAUTHORIZED: 'Apenas o proprietário tem acesso a esta ação.',
};

const sections: Record<string, string> = { experience: 'Experiência', education: 'Formação', skills: 'Competências' };
const fields: Record<string, string> = {
  summary: 'Resumo profissional', role: 'Cargo', organization: 'Organização', start: 'Início', end: 'Fim',
  highlights: 'Destaques', qualification: 'Qualificação', institution: 'Instituição', label: 'Nome do grupo',
  skills: 'Competências',
};

function issueLocation(path: PropertyKey[]) {
  const [locale, section, index, field, line] = path;
  return [
    locale === 'en' ? 'Inglês' : 'Português',
    sections[String(section)],
    typeof index === 'number' ? String(index + 1) : undefined,
    fields[String(field ?? (sections[String(section)] ? undefined : section))],
    typeof line === 'number' ? 'linha ' + (line + 1) : undefined,
  ].filter(Boolean).join(' / ');
}

export async function updateResume(action: ResumeAction, revision: number, input?: unknown): Promise<Result> {
  await requireOwner();
  if (!allowed.has(action) || !Number.isSafeInteger(revision) || revision < 0 || revision > 2_147_483_647) {
    return { ok: false, message: 'Ação ou versão inválida. Recarregue o editor.' };
  }
  try {
    const parsed = action === 'save' ? draftSchema.safeParse(input) : undefined;
    if (parsed && !parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, message: `${issueLocation(issue.path)}: ${issue.message}` };
    }
    if (action === 'review') {
      const draft = await getResumeStudio();
      if (draft.revision !== revision) return { ok: false, message: errors.STALE };
      if (!publishSchema.safeParse(draft.content).success) return { ok: false, message: errors.INVALID_RESUME };
    }
    const { state } = await resumeOperation(action, revision, parsed?.data);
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
