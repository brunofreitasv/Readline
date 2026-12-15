'use server';

import { revalidatePath } from 'next/cache';
import { requireOwner } from '@/features/auth/owner';
import { actionSchema, sectionSchema, validateSettingsInput, type SettingsAction, type SettingsDraft,
  type SettingsInput, type SettingsSection } from './draft-schema';
import { settingsOperation } from './draft-service';

const messages: Record<string, string> = {
  STALE: 'Esta seção mudou em outra sessão. Copie suas alterações e recarregue para conferir o rascunho atual.',
  INVALID_SETTINGS: 'Confira os campos e tente novamente.',
  REVIEW_REQUIRED: 'Prepare a tradução e confirme a revisão das duas versões antes de publicar.',
  UNAUTHORIZED: 'Apenas o proprietário pode alterar as configurações.',
};

type Result = { ok: true; state: SettingsDraft } | { ok: false; message: string };
export async function updateSettingsDraft(section: SettingsSection, action: SettingsAction, revision: number, input?: SettingsInput): Promise<Result> {
  await requireOwner();
  if (!sectionSchema.safeParse(section).success || !actionSchema.safeParse(action).success
    || !Number.isInteger(revision) || revision < 0 || revision > 2_147_483_647
    || !validateSettingsInput(section, action, input)) return { ok: false, message: messages.INVALID_SETTINGS };
  try {
    // Validate in the server action, but normalize just once in the RPC.
    const state = await settingsOperation(section, action, revision, input);
    if (action === 'publish' || action === 'save_shared') revalidatePath('/', 'layout');
    return { ok: true, state };
  } catch (error) {
    return { ok: false, message: (error instanceof Error ? messages[error.message] : null)
      ?? 'Não foi possível atualizar esta seção. Tente novamente.' };
  }
}
