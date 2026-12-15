'use server';

import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { settingsSaveSchema, type SettingsDraft, type SettingsSave } from './draft-schema';
import { publishSettingsSection } from './draft-service';

const messages: Record<string, string> = {
  STALE: 'Esta seção mudou em outra sessão. Copie suas alterações e recarregue para conferir a versão atual.',
  INVALID_SETTINGS: 'Confira os campos e tente novamente.',
  UNAUTHORIZED: 'Apenas o proprietário pode alterar as configurações.',
};

type Result = { ok: true; state: SettingsDraft } | { ok: false; message: string };
export async function saveSettingsSection(command: SettingsSave): Promise<Result> {
  if (!(await isSameOriginRequest())) return { ok: false, message: messages.UNAUTHORIZED };
  await requireOwner();
  if (!settingsSaveSchema.safeParse(command).success) return { ok: false, message: messages.INVALID_SETTINGS };
  try {
    // Validate before forwarding but let the RPC normalize the authoritative write.
    const state = await publishSettingsSection(command);
    revalidatePath('/', 'layout');
    return { ok: true, state };
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return { ok: false, message: (Object.hasOwn(messages, code) ? messages[code] : undefined)
      ?? 'Não foi possível publicar esta seção. Tente novamente.' };
  }
}
