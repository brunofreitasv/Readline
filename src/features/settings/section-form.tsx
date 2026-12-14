'use client';

import { useEffect, useState, useTransition } from 'react';
import type { Locale } from '@/features/articles/types';
import { oppositeLocale } from '@/features/translations/direction';
import { updateSettingsDraft } from './draft-actions';
import type { SettingsAction, SettingsDraft, SettingsInput, SettingsLocalized, SettingsShared } from './draft-schema';

const languages = { pt: 'Português', en: 'Inglês' };
const lang = { pt: 'pt-BR', en: 'en-US' };
const errors: Record<string, string> = {
  AI_DISABLED: 'A tradução automática está desativada.',
  BUDGET_EXCEEDED: 'Limite de gastos da IA atingido.',
  AI_TEMPORARY: 'A IA está indisponível temporariamente.',
  AI_TRANSLATION_FAILED: 'A IA não conseguiu preparar uma tradução válida.',
};
const labels: Partial<Record<SettingsAction, string>> = {
  'save_source': 'Rascunho salvo. O site ainda não mudou.',
  'save_target': 'Tradução salva para revisão.',
  'promote': 'Idioma original alterado no rascunho.',
  'apply_candidate': 'Tradução inserida no rascunho. Confira as duas versões.',
  'review': 'Revisão confirmada. A versão pública ainda não mudou.',
  'publish': 'Publicado nos dois idiomas.',
  'save_shared': 'Campos compartilhados publicados.',
};
const compare = (a: object, b: object) => JSON.stringify(a) !== JSON.stringify(b);
const button = 'studio-button';
const primary = 'studio-button studio-button--primary';

function LocalizedFields({ locale, value, onChange }: {
  locale: Locale; value: SettingsLocalized; onChange: (input: SettingsLocalized) => void;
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
  </> : <>
    <label className="studio-field">Perfil do GitHub
      <input className="studio-control" type="url" value={value.github_url} maxLength={200}
        placeholder="https://github.com/seu-perfil" onChange={(event) => onChange({ ...value, github_url: event.target.value })} /></label>
    <label className="studio-field">Perfil do LinkedIn
      <input className="studio-control" type="url" value={value.linkedin_url} maxLength={200}
        placeholder="https://www.linkedin.com/in/seu-perfil" onChange={(event) => onChange({ ...value, linkedin_url: event.target.value })} /></label>
  </>}</div>;
}

function Copy({ value, locale }: { value: SettingsLocalized; locale: Locale }) {
  return <div lang={lang[locale]}>{'slogan' in value ? <p>{value.slogan}</p>
    : <><p>{value.title}</p>{value.bio && <p style={{ whiteSpace: 'pre-wrap' }}>{value.bio}</p>}</>}</div>;
}

export function SettingsSectionForm({ initial }: { initial: SettingsDraft }) {
  const [state, setState] = useState(initial);
  const [source, setSource] = useState<SettingsLocalized>(initial.localized[initial.sourceLocale]);
  const [target, setTarget] = useState<SettingsLocalized>(initial.localized[oppositeLocale(initial.sourceLocale)]);
  const [shared, setShared] = useState<SettingsShared>(initial.shared);
  const [manual, setManual] = useState(false);
  const [confirm, setConfirm] = useState<'prepare' | 'publish' | 'promote' | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [foreignChange, setForeignChange] = useState(false);
  const [pending, startTransition] = useTransition();
  const section = state.section;
  const revision = state.revision;
  const request = state.activeRequestId;
  const sourceLocale = state.sourceLocale;
  const targetLocale = oppositeLocale(sourceLocale);
  const sourceDirty = compare(source, state.localized[sourceLocale]);
  const targetDirty = compare(target, state.localized[targetLocale]);
  const sharedDirty = compare(shared, state.shared);
  const dirty = sourceDirty || targetDirty || sharedDirty;
  const working = state.preparationStatus === 'queued' || state.preparationStatus === 'running';
  const ready = state.translationSourceVersion === state.sourceVersion;
  const anchor = 'settings-' + section;

  useEffect(() => {
    if (!working || pending || !request || foreignChange) return;
    let stopped = false;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await updateSettingsDraft(section, 'status', revision);
        if (stopped || !result.ok) return;
        if (result.state.revision !== revision || result.state.activeRequestId !== request) {
          setForeignChange(true);
          return;
        }
        // A passive read is never allowed to replace text, even when a job
        // finished while the owner was typing in either edition.
        setState((current) => current.revision === revision && current.activeRequestId === request
          ? { ...current, preparationStatus: result.state.preparationStatus,
            preparationError: result.state.preparationError,
            preparedCandidate: result.state.preparedCandidate } as SettingsDraft : current);
      } catch {
        // A transient status failure must not erase either editing buffer.
      } finally {
        inFlight = false;
      }
    }, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [section, revision, request, working, pending, foreignChange]);

  function act(action: SettingsAction, input?: SettingsInput) {
    if (pending || foreignChange) return;
    setConfirm(null);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await updateSettingsDraft(section, action, revision, input);
        if (!result.ok) { setMessage({ text: result.message, error: true }); return; }
        const next = result.state;
        setState(next);
        setSource(next.localized[next.sourceLocale]);
        setTarget(next.localized[oppositeLocale(next.sourceLocale)]);
        setShared(next.shared);
        if (action === 'promote' || action === 'apply_candidate') setManual(false);
        if (labels[action]) setMessage({ text: labels[action], error: false });
      } catch {
        setMessage({ text: 'Não foi possível atualizar esta seção. Tente novamente.', error: true });
      }
    });
  }

  return <section className="studio-panel studio-flow" aria-labelledby={anchor}>
    <h2 id={anchor}>{section === 'profile' ? 'Perfil público' : 'Identidade do site'}</h2>
    <p>{state.isPublished ? 'As versões salvas correspondem ao site público.'
      : 'As alterações abaixo são privadas até a publicação.'}</p>
    <fieldset className="studio-fieldset" disabled={pending}>
      <legend className="studio-meta">Idioma original: {languages[sourceLocale]}</legend>
      <button type="button" className={button} disabled={dirty} onClick={() => setConfirm('promote')}>
        Tornar {languages[targetLocale].toLowerCase()} o original</button>
      {confirm === 'promote' && <div className="studio-actions">
        <p>A edição em {languages[targetLocale]} será o original. Os textos e a publicação atual serão mantidos.</p>
        <button type="button" className={primary} disabled={dirty} onClick={() => act('promote', { locale: targetLocale })}>Confirmar idioma original</button>
        <button type="button" className={button} onClick={() => setConfirm(null)}>Cancelar</button>
      </div>}
      <div className="studio-form-columns">
        <fieldset className="studio-fieldset studio-inset">
          <legend>Original · {languages[sourceLocale]}</legend>
          <LocalizedFields locale={sourceLocale} value={source} onChange={setSource} />
        </fieldset>
        <fieldset className="studio-fieldset studio-inset">
          <legend>Tradução · {languages[targetLocale]}</legend>
          {manual ? <LocalizedFields locale={targetLocale} value={target} onChange={setTarget} />
            : <Copy value={state.localized[targetLocale]} locale={targetLocale} />}
          {manual ? <div className="studio-actions">
            <button type="button" className={button} disabled={sourceDirty || sharedDirty}
              onClick={() => act('save_target', { locale: targetLocale, content: target })}>
              Salvar tradução manual</button>
            <button type="button" className={button} onClick={() => {
              setManual(false); setTarget(state.localized[targetLocale]);
            }}>{targetDirty ? 'Descartar edição não salva da tradução' : 'Fechar edição da tradução'}</button>
          </div> : <button type="button" className={button} onClick={() => setManual(true)}>Editar tradução manualmente</button>}
        </fieldset>
      </div>
      <fieldset className="studio-fieldset studio-inset">
        <legend>Campos compartilhados entre idiomas</legend>
        <SharedFields value={shared} onChange={setShared} />
        <div className="studio-actions">
          <button type="button" className={button}
            disabled={!state.localizedIsPublic || sourceDirty || targetDirty || (!sharedDirty && state.isPublished)}
            onClick={() => act('save_shared', { content: shared })}>Publicar somente campos compartilhados</button>
        </div>
      </fieldset>
      <div className="studio-actions">
        <button type="button" className={button} disabled={targetDirty || (!sourceDirty && !sharedDirty)}
          onClick={() => act('save_source', { locale: sourceLocale,
            content: { localized: source, ...(sharedDirty ? { shared } : {}) } })}>Salvar rascunho</button>
        {!ready && !state.preparedCandidate && <button type="button" className={button} disabled={dirty || working}
          onClick={() => state.preparationStatus === 'needs_confirmation' ? setConfirm('prepare')
            : act('prepare', request ? { requestId: request } : undefined)}>
          {state.preparationStatus === 'failed' ? 'Tentar tradução novamente' : 'Preparar publicação'}</button>}
        <button type="button" className={button} disabled={dirty || !ready || state.reviewed || state.isPublished}
          onClick={() => act('review')}>Confirmar revisão das duas versões</button>
        <button type="button" className={primary} disabled={dirty || !state.reviewed || state.isPublished}
          onClick={() => setConfirm('publish')}>Publicar nos dois idiomas</button>
      </div>
      {confirm === 'prepare' && <div className="studio-actions">
        <p>Ao usar a nova tradução, o texto substituído será guardado no histórico privado. O site não muda agora.</p>
        <button type="button" className={primary} disabled={dirty} onClick={() => act('prepare', { replaceTarget: true })}>Confirmar preparação</button>
        <button type="button" className={button} onClick={() => setConfirm(null)}>Cancelar</button>
      </div>}
      {confirm === 'publish' && <div className="studio-actions">
        <p>Publicar apenas esta seção, com o texto aprovado nos dois idiomas e os campos compartilhados?</p>
        <button type="button" className={primary} disabled={dirty} onClick={() => act('publish')}>Confirmar publicação</button>
        <button type="button" className={button} onClick={() => setConfirm(null)}>Cancelar</button>
      </div>}
      {state.preparedCandidate && <details className="studio-inset" open>
        <summary>Prévia da tradução preparada</summary>
        <Copy locale={targetLocale} value={state.preparedCandidate} />
        <button type="button" className={button} disabled={dirty || !request}
          onClick={() => request && act('apply_candidate', { requestId: request })}>Usar tradução preparada</button>
      </details>}
      {state.history.length > 0 && <details className="studio-inset">
        <summary>Histórico privado da tradução</summary>
        {state.history.map((entry) => <details key={entry.id}>
          <summary>{languages[entry.locale]} · {entry.createdAt.slice(0, 10)}</summary>
          <Copy locale={entry.locale} value={entry.content} />
          {entry.locale === targetLocale && <button type="button" className={button} disabled={targetDirty}
            onClick={() => { setTarget(entry.content); setManual(true); }}>
            Copiar para a tradução manual</button>}
        </details>)}
      </details>}
    </fieldset>
    {dirty && <p className="studio-meta">Há alterações ainda não salvas.</p>}
    {working && <p role="status">{state.preparationStatus === 'queued' ? 'Tradução em fila.' : 'Preparando a tradução…'}</p>}
    {state.preparationStatus === 'failed' && <p role="status">
      {errors[state.preparationError ?? ''] ?? 'Não foi possível preparar a tradução.'} Você pode tentar novamente ou editar a tradução manualmente.
    </p>}
    {foreignChange && <p role="alert">Esta seção mudou em outra sessão. Copie suas alterações, se houver, e recarregue a página.</p>}
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </section>;
}
