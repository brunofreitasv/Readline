'use server';

import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { resumeCommandSchema, type ResumeCommand } from './schema';
import { resumeOperation, type ResumeStudioState } from './service';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { resumeCopy } from './studio-copy';

type Result = { ok: true; state: ResumeStudioState } | { ok: false; message: string };

function localizedErrors(t: ReturnType<typeof resumeCopy>) {
  const errors: Record<string, string> = {
    STALE: t("O currículo mudou em outra sessão. Recarregue o editor e confira a versão atual."),
    INVALID_RESUME: t("Confira as datas e os campos obrigatórios do currículo."),
    WITHDRAWN: t("Esta versão foi retirada. Salve um novo rascunho antes de publicar novamente."),
    UNAUTHORIZED: t("Apenas o proprietário tem acesso a esta ação."),
  };
  const fields: Record<string, string> = {
    summary: t("Resumo profissional"), experience: t("Experiência"), education: t("Formação"), skills: t("Competências"),
    role: t("Cargo"), organization: t("Organização"), start: t("Início"), end: t("Fim"), highlights: t("Destaques"),
    qualification: t("Qualificação"), institution: t("Instituição"), label: t("Nome do grupo"),
  };

  return { errors, fields };
}

function englishValidationDetail(message: string, fallback: string): string {
  if (message === 'Use o formato AAAA-MM.') return 'Use YYYY-MM format.';
  if (message === 'O fim deve ocorrer após o início.') return 'The end date cannot precede the start date.';
  const characterLimit = /^Use até (\d+) caracteres\.$/.exec(message);
  if (characterLimit) return `Use up to ${characterLimit[1]} characters.`;
  const required = /^Preencha com até (\d+) caracteres\.$/.exec(message);
  if (required) return `Enter a value of up to ${required[1]} characters.`;
  return fallback;
}

export async function updateResume(command: ResumeCommand): Promise<Result> {
  if (!(await isSameOriginRequest())) return { ok: false, message: resumeCopy('pt')("Apenas o proprietário tem acesso a esta ação.") };
  await requireOwner();
  const locale = await getInterfaceLocale();
  const t = resumeCopy(locale);
  const { errors, fields } = localizedErrors(t);
  const parsed = resumeCommandSchema.safeParse(command);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue.path.filter((part) => part !== 'content')
      .map((part) => typeof part === 'number' ? String(part + 1)
        : Object.hasOwn(fields, part) ? fields[String(part)] : undefined)
      .filter(Boolean).join(' / ');
    const detail = locale === 'pt' ? issue.message : englishValidationDetail(issue.message, errors.INVALID_RESUME);
    return { ok: false, message: location ? `${location}: ${detail}` : errors.INVALID_RESUME };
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
      ?? t("Não foi possível atualizar o currículo. Tente novamente.") };
  }
}
