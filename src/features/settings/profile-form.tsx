'use client';

import type { SettingsDraft } from './draft-schema';
import { SettingsSectionForm } from './section-form';

export function ProfileForm({ draft }: { draft: SettingsDraft<'profile'> }) {
  return <SettingsSectionForm initial={draft} />;
}
