'use server';

import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { resumeCommandSchema, type ResumeCommand } from './schema';
import { resumeOperation, type ResumeStudioState } from './service';

type Result = { ok: true; state: ResumeStudioState } | { ok: false; message: string };

const errors: Record<string, string> = {
  STALE: 'O currículo mudou em outra sessão. Recarregue o editor e confira a versão atual.',
  INVALID_RESUME: 'Confira o idioma, as datas e os campos obrigatórios do currículo.',
  WITHDRAWN: 'Esta versão foi retirada. Salve um novo rascunho antes de publicar novamente.',
  UNAUTHORIZED: 'Apenas o proprietário tem acesso a esta ação.',
};
const fields: Record<string, string> = {
  summary: 'Resumo profissional', experience: 'Experiência', education: 'Formação', skills: 'Competências',
  role: 'Cargo', organization: 'Organização', start: 'Início', end: 'Fim', highlights: 'Destaques',
  qualification: 'Qualificação', institution: 'Instituição', label: 'Nome do grupo',
};

export async function updateResume(command: ResumeCommand): Promise<Result> {
  if (!(await isSameOriginRequest())) return { ok: false, message: errors.UNAUTHORIZED };
  await requireOwner();
  const parsed = resumeCommandSchema.safeParse(command);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue.path.filter((part) => part !== 'content')
      .map((part) => typeof part === 'number' ? String(part + 1) : fields[String(part)]).filter(Boolean).join(' / ');
    return { ok: false, message: location ? `${location}: ${issue.message}` : errors.INVALID_RESUME };
  }
  try {
    const state = await resumeOperation(parsed.data);
    if (parsed.data.action === 'publish' || parsed.data.action === 'withdraw') {
      revalidatePath('/pt/resume');
      revalidatePath('/en/resume');
      revalidatePath('/sitemap.xml');
    }
    return { ok: true, state };
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return { ok: false, message: (Object.hasOwn(errors, code) ? errors[code] : undefined)
      ?? 'Não foi possível atualizar o currículo. Tente novamente.' };
  }
}
