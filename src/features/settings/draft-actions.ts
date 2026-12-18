'use server';

import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { settingsSaveSchema, type SettingsDraft, type SettingsSave } from './draft-schema';
import { publishSettingsSection } from './draft-service';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { settingsCopy } from './interface-copy';

type Result = { ok: true; state: SettingsDraft } | { ok: false; message: string };
export async function saveSettingsSection(command: SettingsSave): Promise<Result> {
  const copy = settingsCopy[await getInterfaceLocale()];
  if (!(await isSameOriginRequest())) return { ok: false, message: copy.unauthorized };
  await requireOwner();
  if (!settingsSaveSchema.safeParse(command).success) return { ok: false, message: copy.invalid };
  try {
    // Validate before forwarding but let the RPC normalize the authoritative write.
    const state = await publishSettingsSection(command);
    revalidatePath('/', 'layout');
    return { ok: true, state };
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return { ok: false, message: code === 'STALE' ? copy.stale :
      code === 'INVALID_SETTINGS' ? copy.invalid : code === 'UNAUTHORIZED' ? copy.unauthorized : copy.failed };
  }
}
