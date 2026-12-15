import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { settingsDraftSchema, type SettingsAction, type SettingsDraft, type SettingsInput, type SettingsSection } from './draft-schema';

export async function settingsOperation<S extends SettingsSection>(
  section: S, action: SettingsAction, revision: number, input?: SettingsInput,
): Promise<SettingsDraft<S>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('change_settings_draft', {
    p_section: section,
    p_action: action,
    p_revision: revision,
    p_content: input?.content ?? null,
    p_source_locale: input?.locale ?? null,
    p_request_id: input?.requestId ?? null,
    p_replace_target: input?.replaceTarget === true,
  });
  if (error) throw new Error(error.message);
  const parsed = settingsDraftSchema.parse(data);
  if (parsed.section !== section) throw new Error('SETTINGS_READ_FAILED');
  return parsed as SettingsDraft<S>;
}

export async function getSettingsDraft<S extends SettingsSection>(section: S): Promise<SettingsDraft<S>> {
  return settingsOperation(section, 'status', 0);
}
