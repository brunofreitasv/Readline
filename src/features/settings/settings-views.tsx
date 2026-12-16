'use client';
import { useState, type ReactNode } from 'react';
import { EditorTabs } from '@/features/translations/editor-tabs';
type Section = 'profile' | 'identity' | 'usage' | 'distribution';
export function SettingsViews({ profile, identity, usage, distribution }: { profile: ReactNode; identity: ReactNode; usage: ReactNode; distribution: ReactNode }) {
  const [section, setSection] = useState<Section>('profile');
  return <EditorTabs<Section> label="Seções de configurações" selected={section} onSelect={setSection}
    tabs={[
      { id: 'profile', label: 'Perfil público', content: profile },
      { id: 'identity', label: 'Identidade do site', content: identity },
      { id: 'usage', label: 'Consumo de IA', content: usage },
      { id: 'distribution', label: 'Distribuição', content: distribution },
    ]} />;
}
