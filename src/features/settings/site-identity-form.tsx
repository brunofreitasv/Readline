'use client';

import type { SettingsDraft } from './draft-schema';
import { SettingsSectionForm } from './section-form';

export function SiteIdentityForm({ draft }: { draft: SettingsDraft<'identity'> }) {
  return <SettingsSectionForm initial={draft} />;
}
