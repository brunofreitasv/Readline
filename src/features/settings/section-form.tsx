'use client';

import { useEffect, useRef, useState, useTransition, type MouseEvent } from 'react';
import type { Locale } from '@/features/articles/types';
import { EditorTabs } from '@/features/translations/editor-tabs';
import { editorStage, settingsBufferLocks } from '@/features/translations/editor-stage';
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
  const [view, setView] = useState<'original' | 'review'>('original');
  const [confirm, setConfirm] = useState<'prepare' | 'publish' | 'promote' | null>(null);
  const confirmTrigger = useRef<HTMLElement>(null);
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
  const locks = settingsBufferLocks({ sourceDirty, targetDirty, sharedDirty });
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
        if (action === 'promote' || action === 'apply_candidate' || action === 'save_target') setManual(false);
        if (labels[action]) setMessage({ text: labels[action], error: false });
      } catch {
        setMessage({ text: 'Não foi possível atualizar esta seção. Tente novamente.', error: true });
      }
    });
  }

  const blocked = pending || foreignChange || Boolean(confirm);
  const saveManual = manual && !sourceDirty && !sharedDirty;
  const stage = editorStage({
    save: !targetDirty && (sourceDirty || sharedDirty) || saveManual,
    prepare: !dirty && !working && !ready && !state.preparedCandidate && !manual,
    apply: !dirty && Boolean(state.preparedCandidate && request) && !manual,
    review: !dirty && ready && !state.reviewed && !state.isPublished && !manual,
    publish: !dirty && state.reviewed && !state.isPublished && !manual,
  }, blocked);
  const quiet = button + ' studio-edit-quiet';
  function askConfirm(value: 'prepare' | 'publish' | 'promote', trigger: HTMLElement) {
    confirmTrigger.current = trigger;
    setConfirm(value);
  }
  function primaryAction(event: MouseEvent<HTMLButtonElement>) {
    if (stage === 'save') {
      if (saveManual) {
        if (view !== 'review') return setView('review');
        return act('save_target', { locale: targetLocale, content: target });
      }
      if (view !== 'original') return setView('original');
      return act('save_source', { locale: sourceLocale, content: { localized: source, ...(sharedDirty ? { shared } : {}) } });
    }
    if (stage === 'prepare') {
      setView('review');
      return state.preparationStatus === 'needs_confirmation' ? askConfirm('prepare', event.currentTarget)
        : act('prepare', request ? { requestId: request } : undefined);
    }
    if (view !== 'review') return setView('review');
    if (stage === 'apply' && request) return act('apply_candidate', { requestId: request });
    if (stage === 'review') return act('review');
    if (stage === 'publish') askConfirm('publish', event.currentTarget);
  }
  const primaryLabel = stage === 'save' ? (saveManual ? (view === 'review' ? 'Salvar tradução manual' : 'Voltar para salvar tradução')
    : view === 'original' ? 'Salvar rascunho' : 'Voltar para salvar rascunho')
    : stage === 'prepare' ? (state.preparationStatus === 'failed' ? 'Tentar tradução novamente' : 'Preparar publicação')
    : stage && view !== 'review' ? 'Revisar tradução'
    : stage === 'apply' ? 'Usar tradução preparada'
    : stage === 'review' ? 'Confirmar revisão das duas versões' : 'Publicar nos dois idiomas';
  return <section className="studio-panel studio-flow studio-edit-workspace" aria-labelledby={anchor}>
    <div className="studio-edit-heading">
      <h2 id={anchor}>{section === 'profile' ? 'Perfil público' : 'Identidade do site'}</h2>
      <p>{state.isPublished ? 'As versões salvas correspondem ao site público.' : 'As alterações são privadas até a publicação.'}</p>
    </div>
    <div className="studio-edit-status">
      <p className="studio-meta">Idioma original: {languages[sourceLocale]} · Tradução: {languages[targetLocale]}</p>
      {dirty && <p>Há alterações ainda não salvas.</p>}
      {state.preparedCandidate ? <p role="status">Tradução preparada. Confira antes de usar.</p> : working && <p role="status">{state.preparationStatus === 'queued' ? 'Tradução em fila.' : 'Preparando a tradução…'}</p>}
      {state.preparationStatus === 'failed' && <p role="status">
        {errors[state.preparationError ?? ''] ?? 'Não foi possível preparar a tradução.'} Você pode tentar novamente ou editar a tradução manualmente.
      </p>}
      {foreignChange && <p role="alert">Esta seção mudou em outra sessão. Copie suas alterações, se houver, e recarregue a página.</p>}
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </div>
    <fieldset className="studio-edit-group" disabled={pending || foreignChange || Boolean(confirm)}>
      <EditorTabs<'original' | 'review'> label="Etapas da seção" selected={view} onSelect={setView} tabs={[
        { id: 'original', label: 'Editar original', content: <>
          <fieldset className="studio-edit-group" disabled={locks.original}>
            <legend>Original · {languages[sourceLocale]}</legend>
            <LocalizedFields locale={sourceLocale} value={source} onChange={setSource} />
          </fieldset>
          <fieldset className="studio-edit-group studio-edit-section" disabled={locks.original}>
            <legend>Campos compartilhados entre idiomas</legend>
            <SharedFields value={shared} onChange={setShared} />
            <p className="studio-meta">Esses campos são iguais nas duas versões.</p>
          </fieldset>
          <details className="studio-edit-details">
            <summary>Mais opções</summary>
            <div className="studio-actions">
              <button type="button" className={quiet} disabled={dirty} onClick={(event) => askConfirm('promote', event.currentTarget)}>
                Tornar {languages[targetLocale].toLowerCase()} o original</button>
              <button type="button" className={quiet}
                disabled={!state.localizedIsPublic || sourceDirty || targetDirty || (!sharedDirty && state.isPublished)}
                onClick={() => act('save_shared', { content: shared })}>Publicar somente campos compartilhados</button>
            </div>
          </details>
        </> },
        { id: 'review', label: 'Tradução e revisão', content: <>
          <div className="studio-edit-heading">
            <h3>Tradução · {languages[targetLocale]}</h3>
            <p>{ready ? 'Confira o original e a tradução salvos antes de publicar.' : 'Prepare uma tradução a partir do original salvo ou edite-a manualmente.'}</p>
          </div>
          {state.preparedCandidate && <details className="studio-inset studio-edit-details" open>
            <summary>Prévia da tradução preparada</summary>
            <Copy locale={targetLocale} value={state.preparedCandidate} />
            <p className="studio-meta">A prévia ainda não substituiu o rascunho salvo.</p>
          </details>}
          <div className="studio-form-columns">
            <fieldset className="studio-fieldset studio-inset">
              <legend>Original salvo · {languages[sourceLocale]}</legend>
              <Copy value={state.localized[sourceLocale]} locale={sourceLocale} />
            </fieldset>
            <fieldset className="studio-fieldset studio-inset">
              <legend>Tradução · {languages[targetLocale]}</legend>
              {manual ? <fieldset disabled={locks.target} className="studio-edit-group"><LocalizedFields locale={targetLocale} value={target} onChange={setTarget} /></fieldset>
                : <Copy value={state.localized[targetLocale]} locale={targetLocale} />}
              {!manual ? <button type="button" className={quiet} disabled={locks.target} onClick={() => setManual(true)}>Editar tradução manualmente</button>
                : <button type="button" className={quiet} onClick={() => {
                  setManual(false); setTarget(state.localized[targetLocale]);
                }}>{targetDirty ? 'Descartar edição não salva da tradução' : 'Fechar edição da tradução'}</button>}
            </fieldset>
          </div>
          {state.history.length > 0 && <details className="studio-edit-details">
            <summary>Histórico privado da tradução</summary>
            {state.history.map((entry) => <details key={entry.id} className="studio-inset">
              <summary>{languages[entry.locale]} · {entry.createdAt.slice(0, 10)}</summary>
              <Copy locale={entry.locale} value={entry.content} />
              {entry.locale === targetLocale && <button type="button" className={quiet} disabled={targetDirty || locks.target}
                onClick={() => { setTarget(entry.content); setManual(true); }}>Copiar para a tradução manual</button>}
            </details>)}
          </details>}
        </> },
      ]} />
    </fieldset>
    {confirm && <div className="studio-inset studio-edit-confirmation" role="group" aria-label="Confirmar alteração">
      <p>{confirm === 'promote' ? `A edição em ${languages[targetLocale]} será o original. Os textos e a publicação atual serão mantidos.`
        : confirm === 'prepare' ? 'Ao usar a nova tradução, o texto substituído será guardado no histórico privado. O site não muda agora.'
        : 'Publicar apenas esta seção, com o texto aprovado nos dois idiomas e os campos compartilhados?'}</p>
      <div className="studio-actions">
        <button type="button" className={button} autoFocus onClick={() => {
          setConfirm(null);
          window.requestAnimationFrame(() => {
            if (confirmTrigger.current?.isConnected) confirmTrigger.current.focus();
            else document.getElementById(anchor + '-stage-action')?.focus();
          });
        }}>Cancelar</button>
        <button type="button" className={primary} disabled={dirty || pending || foreignChange}
          onClick={() => confirm === 'promote' ? act('promote', { locale: targetLocale })
            : confirm === 'prepare' ? act('prepare', { replaceTarget: true }) : act('publish')}>
          {confirm === 'promote' ? 'Confirmar idioma original' : confirm === 'prepare' ? 'Confirmar preparação' : 'Confirmar publicação'}
        </button>
      </div>
    </div>}
    <div className="studio-edit-actions">
      <p className="studio-meta">{pending ? 'Salvando…' : targetDirty && view === 'original' ? 'Volte à tradução para salvar ou descartar sua edição.'
        : dirty ? 'Salve as alterações antes de preparar ou publicar.'
        : manual ? 'Salve a tradução para continuar a revisão.' : state.isPublished ? 'Publicado nos dois idiomas.'
        : working ? 'A tradução aparecerá aqui quando estiver pronta.' : 'A publicação só muda o site após a revisão das duas versões.'}</p>
      {stage && <button type="button" className={primary} id={anchor + '-stage-action'} onClick={primaryAction}>{primaryLabel}</button>}
    </div>
  </section>;
}
