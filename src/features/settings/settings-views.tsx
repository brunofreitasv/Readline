'use client';
import { useState, type ReactNode } from 'react';
import { EditorTabs } from '@/features/translations/editor-tabs';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { settingsCopy } from './interface-copy';
type Section = 'profile' | 'identity' | 'language' | 'usage' | 'distribution';
export function SettingsViews({ profile, identity, language, usage, distribution }: { profile: ReactNode; identity: ReactNode; language?: ReactNode; usage: ReactNode; distribution: ReactNode }) {
  const copy = settingsCopy[useInterfaceLocale()];
  const [section, setSection] = useState<Section>('profile');
  return <EditorTabs<Section> label={copy.sections} selected={section} onSelect={setSection}
    tabs={[
      { id: 'profile', label: copy.profile, content: profile },
      { id: 'identity', label: copy.identity, content: identity },
      { id: 'language', label: copy.language, content: language },
      { id: 'usage', label: copy.usage, content: usage },
      { id: 'distribution', label: copy.distribution, content: distribution },
    ]} />;
}
