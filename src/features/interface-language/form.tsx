'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { settingsCopy } from '@/features/settings/interface-copy';
import { saveInterfaceLocale } from './actions';
import { isInterfaceLocale, type InterfaceLocale } from './locale';
import { useInterfaceLocale } from './provider';

type Status = 'saved' | 'stale' | 'failed' | null;

export function InterfaceLanguageForm({ saved }: { saved: InterfaceLocale | null }) {
  const copy = settingsCopy[useInterfaceLocale()];
  const [expected, setExpected] = useState(saved);
  const [selected, setSelected] = useState<InterfaceLocale>(saved ?? 'pt');
  const [status, setStatus] = useState<Status>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || expected === null || selected === expected) return;
    setStatus(null);
    startTransition(async () => {
      try {
        const result = await saveInterfaceLocale(expected, selected);
        if (result.ok) {
          setExpected(result.locale);
          setStatus('saved');
        } else {
          setStatus(result.code === 'STALE' ? 'stale' : 'failed');
        }
      } catch {
        setStatus('failed');
      }
    });
  }

  return <section className="studio-panel studio-flow" aria-labelledby="interface-language-heading">
    <div className="studio-edit-heading">
      <h2 id="interface-language-heading">{copy.language}</h2>
      <p>{copy.languageHelp}</p>
    </div>
    {saved === null ? <p role="status">{copy.languageUnavailable}</p> :
      <form className="studio-flow" onSubmit={submit}>
        <label className="studio-field" htmlFor="site-interface-language">{copy.language}</label>
        <select className="studio-control" id="site-interface-language" value={selected} disabled={pending}
          onChange={event => {
            const value = event.target.value;
            if (isInterfaceLocale(value)) { setSelected(value); setStatus(null); }
          }}>
          <option value="pt" lang="pt-BR">Português</option>
          <option value="en" lang="en-US">English</option>
        </select>
        <div className="studio-edit-actions">
          {status === 'saved' && <p role="status">{copy.languageSaved}</p>}
          {status === 'failed' && <p role="alert">{copy.languageFailed}</p>}
          {status === 'stale' && <p role="alert">{copy.languageStale}</p>}
          <button type="submit" className="studio-button studio-button--primary" disabled={pending || selected === expected}>
            {pending ? copy.savingLanguage : copy.saveLanguage}
          </button>
        </div>
      </form>}
  </section>;
}
