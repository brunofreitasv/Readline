'use client';

import { useState, useTransition, type FormEvent } from 'react';
import type { Locale } from '@/features/articles/types';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { settingsCopy } from './interface-copy';
import { saveSettingsSection } from './draft-actions';
import type { SettingsDraft, SettingsContent, SettingsSave, SettingsShared } from './draft-schema';

const lang = { pt: 'pt-BR', en: 'en-US' };
const differs = (a: object, b: object) => JSON.stringify(a) !== JSON.stringify(b);

function ContentFields({ locale, value, onChange }: {
  locale: Locale; value: SettingsContent; onChange: (input: SettingsContent) => void;
}) {
  const copy = settingsCopy[useInterfaceLocale()];
  if ('slogan' in value) return <label className="studio-field">{copy.slogan}
    <input className="studio-control" lang={lang[locale]} value={value.slogan} maxLength={160} required
      onChange={(event) => onChange({ slogan: event.target.value })} /></label>;
  return <>
    <label className="studio-field">{copy.name}
      <input className="studio-control" lang={lang[locale]} value={value.title} maxLength={100} required
        onChange={(event) => onChange({ ...value, title: event.target.value })} /></label>
    <label className="studio-field">{copy.about}
      <textarea className="studio-control" lang={lang[locale]} value={value.bio} maxLength={3000} rows={4}
        onChange={(event) => onChange({ ...value, bio: event.target.value })} /></label>
  </>;
}

function SharedFields({ locale, value, onChange }: { locale: Locale; value: SettingsShared; onChange: (input: SettingsShared) => void }) {
  const copy = settingsCopy[useInterfaceLocale()];
  return <div className="studio-form-columns">{'site_title' in value ? <>
    <label className="studio-field">{copy.siteTitle}
      <input className="studio-control" value={value.site_title} maxLength={64}
        onChange={(event) => onChange({ ...value, site_title: event.target.value })} required /></label>
    <label className="studio-field">{copy.browserTitle}
      <input className="studio-control" value={value.browser_title} maxLength={64}
        onChange={(event) => onChange({ ...value, browser_title: event.target.value })} required /></label>
    <label className="studio-field">{copy.themeLine}
      <input className="studio-control" lang={lang[locale]} value={value.theme_line} maxLength={160}
        onChange={(event) => onChange({ ...value, theme_line: event.target.value })} />
      <span className="studio-meta">{copy.themeLineHint}</span></label>
    <label className="studio-field">{copy.footer}
      <input className="studio-control" value={value.footer_text} maxLength={160}
        onChange={(event) => onChange({ ...value, footer_text: event.target.value })} />
      <span className="studio-meta">{copy.footerHint}</span></label>
  </> : <>
    <label className="studio-field">{copy.github}
      <input className="studio-control" inputMode="url" value={value.github_url} maxLength={200}
        placeholder="https://github.com/username" onChange={(event) => onChange({ ...value, github_url: event.target.value })} /></label>
    <label className="studio-field">{copy.linkedin}
      <input className="studio-control" inputMode="url" value={value.linkedin_url} maxLength={200}
        placeholder="https://www.linkedin.com/in/username" onChange={(event) => onChange({ ...value, linkedin_url: event.target.value })} /></label>
  </>}</div>;
}

export function SettingsSectionForm({ initial }: { initial: SettingsDraft }) {
  const copy = settingsCopy[useInterfaceLocale()];
  const [state, setState] = useState(initial);
  const [content, setContent] = useState<SettingsContent>(state.content);
  const [shared, setShared] = useState<SettingsShared>(state.shared);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const dirty = differs(content, state.content) || differs(shared, state.shared);
  const anchor = 'settings-' + state.section;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (!dirty && state.isPublished)) return;
    setMessage(null);
    startTransition(async () => {
      try {
        // Field shapes are selected from the server-validated section; the
        // action validates the discriminated command again across the boundary.
        const result = await saveSettingsSection({ section: state.section, revision: state.revision,
          content, shared } as SettingsSave);
        if (!result.ok) { setMessage({ text: result.message, error: true }); return; }
        setState(result.state);
        setContent(result.state.content);
        setShared(result.state.shared);
        setMessage({ text: copy.published, error: false });
      } catch {
        setMessage({ text: copy.failed, error: true });
      }
    });
  }

  return <section className="studio-panel studio-flow studio-edit-workspace" aria-labelledby={anchor}>
    <div className="studio-edit-heading">
      <h2 id={anchor}>{state.section === 'profile' ? copy.profile : copy.identity}</h2>
      <p>{copy.publishHint}</p>
    </div>
    <form className="studio-flow" onSubmit={save}>
      <fieldset className="studio-edit-group" disabled={pending}>
        <ContentFields locale={state.sourceLocale} value={content} onChange={setContent} />
      </fieldset>
      <fieldset className="studio-edit-group studio-edit-section" disabled={pending}>
        <legend>{state.section === 'profile' ? copy.links : copy.siteData}</legend>
        <SharedFields locale={state.sourceLocale} value={shared} onChange={setShared} />
      </fieldset>
      <div className="studio-edit-actions">
        {message ? <p role={message.error ? 'alert' : 'status'}>{message.text}</p> :
          <p className="studio-meta">{dirty ? copy.unsaved : ''}</p>}
        <button type="submit" className="studio-button studio-button--primary" disabled={pending || (!dirty && state.isPublished)}>
          {pending ? copy.publishing : copy.publish}
        </button>
      </div>
    </form>
  </section>;
}
