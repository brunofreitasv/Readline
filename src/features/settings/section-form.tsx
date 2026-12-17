'use client';

import { useState, useTransition, type FormEvent } from 'react';
import type { Locale } from '@/features/articles/types';
import { saveSettingsSection } from './draft-actions';
import type { SettingsDraft, SettingsContent, SettingsSave, SettingsShared } from './draft-schema';

const lang = { pt: 'pt-BR', en: 'en-US' };
const languageName = { pt: 'português', en: 'inglês' };
const differs = (a: object, b: object) => JSON.stringify(a) !== JSON.stringify(b);

function ContentFields({ locale, value, onChange }: {
  locale: Locale; value: SettingsContent; onChange: (input: SettingsContent) => void;
}) {
  if ('slogan' in value) return <label className="studio-field">Slogan
    <input className="studio-control" lang={lang[locale]} value={value.slogan} maxLength={160} required
      onChange={(event) => onChange({ slogan: event.target.value })} /></label>;
  return <>
    <label className="studio-field">Nome
      <input className="studio-control" lang={lang[locale]} value={value.title} maxLength={100} required
        onChange={(event) => onChange({ ...value, title: event.target.value })} /></label>
    <label className="studio-field">Sobre
      <textarea className="studio-control" lang={lang[locale]} value={value.bio} maxLength={3000} rows={4}
        onChange={(event) => onChange({ ...value, bio: event.target.value })} /></label>
  </>;
}

function SharedFields({ value, onChange }: { value: SettingsShared; onChange: (input: SettingsShared) => void }) {
  return <div className="studio-form-columns">{'site_title' in value ? <>
    <label className="studio-field">Título do site
      <input className="studio-control" value={value.site_title} maxLength={64}
        onChange={(event) => onChange({ ...value, site_title: event.target.value })} required /></label>
    <label className="studio-field">Nome na aba do navegador
      <input className="studio-control" value={value.browser_title} maxLength={64}
        onChange={(event) => onChange({ ...value, browser_title: event.target.value })} required /></label>
    <label className="studio-field">Texto do rodapé
      <input className="studio-control" value={value.footer_text} maxLength={160}
        onChange={(event) => onChange({ ...value, footer_text: event.target.value })} />
      <span className="studio-meta">Deixe em branco para mostrar apenas os links.</span></label>
  </> : <>
    <label className="studio-field">Perfil do GitHub
      <input className="studio-control" inputMode="url" value={value.github_url} maxLength={200}
        placeholder="https://github.com/seu-perfil" onChange={(event) => onChange({ ...value, github_url: event.target.value })} /></label>
    <label className="studio-field">Perfil do LinkedIn
      <input className="studio-control" inputMode="url" value={value.linkedin_url} maxLength={200}
        placeholder="https://www.linkedin.com/in/seu-perfil" onChange={(event) => onChange({ ...value, linkedin_url: event.target.value })} /></label>
  </>}</div>;
}

export function SettingsSectionForm({ initial }: { initial: SettingsDraft }) {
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
        setMessage({ text: 'Alterações publicadas.', error: false });
      } catch {
        setMessage({ text: 'Não foi possível publicar esta seção. Tente novamente.', error: true });
      }
    });
  }

  return <section className="studio-panel studio-flow studio-edit-workspace" aria-labelledby={anchor}>
    <div className="studio-edit-heading">
      <h2 id={anchor}>{state.section === 'profile' ? 'Perfil público' : 'Identidade do site'}</h2>
      <p>Salvar publica esta seção no site. As outras seções não mudam.</p>
      <p className="studio-meta">{`Idioma do original: ${languageName[state.sourceLocale]}`}</p>
    </div>
    <form className="studio-flow" onSubmit={save}>
      <fieldset className="studio-edit-group" disabled={pending}>
        <ContentFields locale={state.sourceLocale} value={content} onChange={setContent} />
      </fieldset>
      <fieldset className="studio-edit-group studio-edit-section" disabled={pending}>
        <legend>{state.section === 'profile' ? 'Links' : 'Dados do site'}</legend>
        <SharedFields value={shared} onChange={setShared} />
      </fieldset>
      <div className="studio-edit-actions">
        {message ? <p role={message.error ? 'alert' : 'status'}>{message.text}</p> :
          <p className="studio-meta">{dirty ? 'Há alterações ainda não salvas.' : ''}</p>}
        <button type="submit" className="studio-button studio-button--primary" disabled={pending || (!dirty && state.isPublished)}>
          {pending ? 'Publicando…' : 'Salvar e publicar'}
        </button>
      </div>
    </form>
  </section>;
}
