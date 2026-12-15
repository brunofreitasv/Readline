'use client';

import { useId, type ReactNode } from 'react';
import { nextEditorTab } from './editor-stage';

export function EditorTabs<T extends string>({ label, selected, onSelect, tabs }: {
  label: string; selected: T; onSelect: (id: T) => void;
  tabs: readonly { id: T; label: string; content: ReactNode }[];
}) {
  const id = useId();
  return <div className="studio-edit-tabs">
    <div className="studio-edit-tablist" role="tablist" aria-label={label}>
      {tabs.map((tab) => <button key={tab.id} type="button" role="tab"
        id={`${id}-tab-${tab.id}`} aria-controls={`${id}-panel-${tab.id}`}
        aria-selected={selected === tab.id} tabIndex={selected === tab.id ? 0 : -1}
        onClick={() => onSelect(tab.id)} onKeyDown={(event) => {
          const next = nextEditorTab(tabs.map((item) => item.id), tab.id, event.key);
          if (!next) return;
          event.preventDefault();
          onSelect(next);
          document.getElementById(`${id}-tab-${next}`)?.focus();
        }}>{tab.label}</button>)}
    </div>
    {tabs.map((tab) => <div key={tab.id} role="tabpanel" tabIndex={0}
      id={`${id}-panel-${tab.id}`} aria-labelledby={`${id}-tab-${tab.id}`}
      className="studio-edit-tabpanel" hidden={selected !== tab.id}>{tab.content}</div>)}
  </div>;
}
