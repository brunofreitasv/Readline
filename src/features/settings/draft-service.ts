import 'server-only';

import { createClient } from '@/lib/supabase/server';
import { settingsDraftSchema, settingsRecoverySchema, type SettingsDraft, type SettingsRecovery, type SettingsSave, type SettingsSection } from './draft-schema';

function parseSection<S extends SettingsSection>(section: S, data: unknown): SettingsDraft<S> {
  const parsed = settingsDraftSchema.parse(data);
  if (parsed.section !== section) throw new Error('SETTINGS_READ_FAILED');
  return parsed as SettingsDraft<S>;
}

export async function getSettingsDraft<S extends SettingsSection>(section: S): Promise<SettingsDraft<S>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('read_settings_section_v4', { p_section: section });
  if (error) throw new Error(error.message);
  return parseSection(section, data);
}

export async function publishSettingsSection(command: SettingsSave): Promise<SettingsDraft> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('save_settings_section_v4', {
    p_section: command.section, p_expected_revision: command.revision,
    p_content: command.content, p_shared: command.shared,
  });
  if (error) throw new Error(error.message);
  return parseSection(command.section, data);
}

export async function getSettingsRecovery(section: SettingsSection): Promise<SettingsRecovery> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('read_settings_recovery_v4', { p_section: section });
  if (error) throw new Error(error.message);
  return settingsRecoverySchema.parse(data);
}
