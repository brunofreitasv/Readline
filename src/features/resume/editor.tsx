'use client';

import { useCallback, useEffect, useId, useRef, useState, useTransition, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Locale } from '@/features/articles/types';
import { updateResume } from './actions';
import { archivedResumeForManualEdit, localizedPublishSchema, resumeLimits, resumePairCompatible, type LocalizedResume, type ResumeDraft } from './schema';
import { ResumeContent } from './resume-content';
import { EditorTabs } from '@/features/translations/editor-tabs';
import { editorStage } from '@/features/translations/editor-stage';
import { oppositeLocale } from '@/features/translations/direction';
import type { ResumeAction, ResumeInput, ResumeStudioState } from './service';

const languages = ['pt', 'en'] as const;
const names = { pt: 'Português', en: 'Inglês' };
const contentLanguages = { pt: 'pt-BR', en: 'en-US' };

function TextField({ label, value, onChange, maxLength = 160 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number;
}) {
  return <label className="studio-field">{label}<input className="studio-control" value={value}
    maxLength={maxLength} onChange={(event) => onChange(event.target.value)} /></label>;
}

function Months({ start, end, onChange }: {
  start?: string; end?: string; onChange: (patch: { start?: string; end?: string }) => void;
}) {
  return <div className="studio-resume-pair">
    <label className="studio-field">Início (AAAA-MM)<input className="studio-control" value={start ?? ''}
      maxLength={7} onChange={(event) => onChange({ start: event.target.value || undefined })} /></label>
    <label className="studio-field">Fim (AAAA-MM)<input className="studio-control" value={end ?? ''}
      maxLength={7} onChange={(event) => onChange({ end: event.target.value || undefined })} /></label>
  </div>;
}

function ResumeFields({ locale, value, onChange, disabled, translation = false }: {
  locale: Locale; value: LocalizedResume; onChange: (value: LocalizedResume) => void; disabled: boolean; translation?: boolean;
}) {
  const change = (patch: Partial<LocalizedResume>) => onChange({ ...value, ...patch });
  const edit = <K extends 'experience' | 'education' | 'skills'>(key: K, index: number, patch: Partial<LocalizedResume[K][number]>) => {
    const list = value[key].map((entry, position) => position === index ? { ...entry, ...patch } : entry);
    change({ [key]: list });
  };
  return <fieldset disabled={disabled} className="studio-fieldset studio-edit-group studio-resume-fields">
    <legend>{translation ? 'Tradução' : 'Original'} · {names[locale]}</legend>
    <section className="studio-edit-section"><h2>Resumo</h2>
    <label className="studio-field">Resumo profissional<textarea className="studio-control" lang={contentLanguages[locale]}
      rows={4} maxLength={1200} value={value.summary}
      onChange={(event) => change({ summary: event.target.value })} /></label>

    </section>
    <section className="studio-edit-section"><h2>Experiência</h2>
    {value.experience.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Experiência {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField label="Cargo" value={entry.role} onChange={(role) => edit('experience', index, { role })} />
        {!translation && <TextField label="Organização" value={entry.organization} onChange={(organization) => edit('experience', index, { organization })} />}
      </div>
      {!translation && <Months start={entry.start} end={entry.end} onChange={(patch) =>
        edit('experience', index, { ...patch, ...('start' in patch ? { start: patch.start ?? '' } : {}) })} />}
      {translation ? entry.highlights.map((line, lineIndex) =>
        <TextField key={lineIndex} label={`Destaque ${lineIndex + 1}`} value={line} maxLength={300}
          onChange={(highlight) => edit('experience', index, { highlights: entry.highlights.map((current, position) =>
            position === lineIndex ? highlight : current) })} />)
        : <label className="studio-field">Destaques (um por linha)<textarea className="studio-control" lang={contentLanguages[locale]}
          rows={3} value={entry.highlights.join('\n')}
          onChange={(event) => edit('experience', index, { highlights: event.target.value.split('\n') })} /></label>}
      {!translation && <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ experience: value.experience.filter((_, position) => index !== position) })}>Remover experiência {index + 1}</button>}
    </fieldset>)}
    {!translation && <button type="button" className="studio-button" disabled={value.experience.length >= resumeLimits.experience}
      onClick={() => change({ experience: [...value.experience, { role: '', organization: '', start: '', highlights: [] }] })}>Adicionar experiência</button>}

    </section>
    <section className="studio-edit-section"><h2>Formação</h2>
    {value.education.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Formação {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField label="Qualificação" value={entry.qualification} onChange={(qualification) => edit('education', index, { qualification })} />
        {!translation && <TextField label="Instituição" value={entry.institution} onChange={(institution) => edit('education', index, { institution })} />}
      </div>
      {!translation && <>
        <Months start={entry.start} end={entry.end} onChange={(patch) => edit('education', index, patch)} />
        <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
          change({ education: value.education.filter((_, position) => index !== position) })}>Remover formação {index + 1}</button>
      </>}
    </fieldset>)}
    {!translation && <button type="button" className="studio-button" disabled={value.education.length >= resumeLimits.education}
      onClick={() => change({ education: [...value.education, { qualification: '', institution: '' }] })}>Adicionar formação</button>}

    </section>
    <section className="studio-edit-section"><h2>Competências</h2>
    {value.skills.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Grupo de competências {index + 1}</legend>
      <TextField label="Nome do grupo" value={entry.label} onChange={(label) => edit('skills', index, { label })} />
      {!translation && <><label className="studio-field">Competências (uma por linha)<textarea className="studio-control" lang={contentLanguages[locale]}
        rows={3} value={entry.skills.join('\n')}
        onChange={(event) => edit('skills', index, { skills: event.target.value.split('\n') })} /></label>
        <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
          change({ skills: value.skills.filter((_, position) => index !== position) })}>Remover grupo {index + 1}</button>
      </>}
    </fieldset>)}
    {!translation && <button type="button" className="studio-button" disabled={value.skills.length >= resumeLimits.skills}
      onClick={() => change({ skills: [...value.skills, { label: '', skills: [] }] })}>Adicionar grupo</button>}
    </section>
  </fieldset>;
}

function PrivatePreview({ content }: { content: ResumeDraft }) {
  const id = useId();
  const [locale, setLocale] = useState<Locale>('pt');
  function move(event: KeyboardEvent<HTMLButtonElement>) {
    const direction = event.key;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(direction)) return;
    event.preventDefault();
    const next = direction === 'Home' ? 'pt' : direction === 'End' ? 'en' : locale === 'pt' ? 'en' : 'pt';
    setLocale(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }
  return <section className="studio-panel studio-resume-preview" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>Prévia do rascunho salvo</h2>
    <p className="studio-feedback">Visível apenas no estúdio.</p>
    <div role="tablist" aria-label="Idioma da prévia" className="studio-actions">
      {languages.map((language) => <button key={language} type="button" role="tab" id={`${id}-tab-${language}`}
        className="studio-button"
        aria-selected={locale === language} aria-controls={`${id}-panel-${language}`} tabIndex={locale === language ? 0 : -1}
        onKeyDown={move} onClick={() => setLocale(language)}>{names[language]}</button>)}
    </div>
    {languages.map((language) => <div key={language} role="tabpanel" id={`${id}-panel-${language}`} className="studio-resume-preview-content"
      aria-labelledby={`${id}-tab-${language}`} lang={contentLanguages[language]} tabIndex={0} hidden={locale !== language}>
      {content[language].summary || content[language].experience.length || content[language].education.length || content[language].skills.length
        ? <ResumeContent content={content[language]} locale={language} />
        : <p lang="pt-BR">Ainda não há conteúdo neste rascunho.</p>}
    </div>)}
  </section>;
}

const notices: Partial<Record<ResumeAction, string>> = {
  save_source: 'Rascunho salvo.', save_target: 'Tradução salva.', promote: 'Idioma original atualizado.',
  apply_candidate: 'A tradução preparada foi salva no rascunho.',
  discard: 'Rascunho descartado.', review: 'Revisão da tradução confirmada.',
  publish: 'Currículo publicado nos dois idiomas.', withdraw: 'Currículo retirado nos dois idiomas.',
};

function cleanLines(lines: string[]) {
  return lines.map((line) => line.trim()).filter(Boolean);
}

function cleanLocale(value: LocalizedResume): LocalizedResume {
  return {
    ...value,
    experience: value.experience.map((entry) => ({ ...entry, highlights: cleanLines(entry.highlights) })),
    skills: value.skills.map((entry) => ({ ...entry, skills: cleanLines(entry.skills) })),
  };
}

function emptyTranslation(source: LocalizedResume): LocalizedResume {
  return {
    summary: '',
    experience: source.experience.map((entry) => ({ ...entry, role: '', highlights: entry.highlights.map(() => '') })),
    education: source.education.map((entry) => ({ ...entry, qualification: '' })),
    skills: source.skills.map((entry) => ({ ...entry, label: '' })),
  };
}

function hasText(value: LocalizedResume) {
  return Boolean(value.summary || value.experience.length || value.education.length || value.skills.length);
}

type Confirmation = 'discard' | 'withdraw' | 'replace' | 'promote';

export function ResumeEditor({ initial }: { initial: ResumeStudioState }) {
  const [state, setState] = useState(initial);
  const sourceLocale = state.sourceLocale;
  const targetLocale = oppositeLocale(sourceLocale);
  const [draft, setDraft] = useState(initial.content[initial.sourceLocale]);
  const [targetDraft, setTargetDraft] = useState<LocalizedResume>();
  const [view, setView] = useState<'original' | 'review'>('original');
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ text: string; error: boolean; focus: boolean }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const confirmationTrigger = useRef<HTMLElement>(null);
  const focusFeedback = useCallback((feedback: HTMLParagraphElement | null) => {
    if (message?.focus) feedback?.focus();
  }, [message]);
  const source = state.content[sourceLocale];
  const target = state.content[targetLocale];
  const dirty = JSON.stringify(draft) !== JSON.stringify(source);
  const editingTarget = targetDraft !== undefined;
  const status = state.preparationStatus;
  const prepared = state.preparedCandidate;
  const working = !prepared && (status === 'queued' || status === 'running');
  const ready = status === 'ready';
  const sourceReady = localizedPublishSchema.safeParse(source).success;
  const liveRelease = state.release && !state.release.withdrawnAt ? state.release : null;

  useEffect(() => {
    if (!working || pending || dirty || editingTarget || confirmation) return;
    let current = true;
    let timer: number;
    const poll = async () => {
      try {
        const result = await updateResume('status', 0);
        if (!current) return;
        if (result.ok) {
          if (result.state.revision !== state.revision) {
            setMessage({ text: 'O currículo mudou em outra sessão. Recarregue o editor para conferir a versão mais recente.', error: true, focus: false });
            return;
          }
          // Polling only refreshes server status. It never writes a candidate
          // or replaces either text buffer, even if a local edit just began.
          setState(result.state);
        }
      } catch {
        // A temporary status error should not erase the saved draft.
      }
      if (current) timer = window.setTimeout(poll, 2500);
    };
    timer = window.setTimeout(poll, 1500);
    return () => { current = false; window.clearTimeout(timer); };
  }, [working, pending, dirty, editingTarget, confirmation, state.revision]);

  useEffect(() => {
    if (!dirty && !editingTarget) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const guardNavigation = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest('a[href]') as HTMLAnchorElement | null;
      if (!link || link.target === '_blank' || link.href === window.location.href
        || (link.pathname === window.location.pathname && link.search === window.location.search && link.hash)) return;
      if (!window.confirm('Sair e perder as alterações não salvas?')) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guardNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guardNavigation, true);
    };
  }, [dirty, editingTarget]);

  function run(action: ResumeAction, input?: ResumeInput) {
    setConfirmation(undefined);
    setMessage(undefined);
    const focus = action === 'discard' || action === 'publish' || action === 'withdraw';
    startTransition(async () => {
      try {
        const result = await updateResume(action, action === 'withdraw' && liveRelease ? liveRelease.revision : state.revision, input);
        if (!result.ok) { setMessage({ text: result.message, error: true, focus }); return; }
        setState(result.state);
        // Withdrawal affects only the public release.
        if (action !== 'withdraw') {
          setDraft(result.state.content[result.state.sourceLocale]);
          setTargetDraft(undefined);
        }
        const text = notices[action];
        if (text) setMessage({ text, error: false, focus });
      } catch {
        setMessage({ text: 'Não foi possível atualizar o currículo. Tente novamente.', error: true, focus });
      }
    });
  }

  function ask(value: Confirmation, trigger: HTMLElement) {
    confirmationTrigger.current = trigger;
    setConfirmation(value);
  }

  function confirm() {
    if (confirmation === 'promote') run('promote', { type: 'promote', locale: targetLocale });
    else if (confirmation === 'replace') run('prepare', { type: 'prepare', replaceTarget: true });
    else if (confirmation) run(confirmation);
  }

  const confirmationText: Record<Confirmation, string> = {
    discard: 'Descartar os rascunhos em português e inglês? A versão publicada permanece disponível.',
    withdraw: 'Retirar o currículo público nos dois idiomas?',
    replace: 'Preparar uma nova tradução para substituir o rascunho salvo? A versão publicada não será alterada.',
    promote: `Usar ${names[targetLocale].toLowerCase()} como original? A outra versão precisará de nova preparação e revisão.`,
  };
  const confirmLabel: Record<Confirmation, string> = {
    discard: 'Confirmar descarte', withdraw: 'Confirmar retirada',
    replace: 'Confirmar substituição', promote: 'Confirmar novo original',
  };
  const failureText = state.preparationError === 'BUDGET_EXCEEDED' ? 'Limite de gastos da IA atingido.'
    : state.preparationError === 'AI_DISABLED' ? 'A tradução automática está desativada.'
      : 'A tradução automática falhou.';
  const waitingText = {
    missing: 'Ainda não há tradução.', stale: 'A tradução não corresponde ao original atual.',
    needs_confirmation: 'O rascunho da tradução não corresponde ao original atual.',
    queued: 'Tradução em fila.', running: prepared ? 'Há uma tradução preparada para conferir.' : 'Preparando tradução.',
    ready: state.reviewed ? 'Revisão confirmada.' : 'A tradução está pronta para revisão.',
    failed: failureText,
  }[status];

  const blocked = pending || Boolean(confirmation);
  const stage = editorStage({
    save: editingTarget ? resumePairCompatible(source, targetDraft) : dirty,
    prepare: !dirty && !editingTarget && !working && !prepared && !ready && sourceReady,
    apply: !dirty && !editingTarget && Boolean(prepared && state.activeRequestId),
    review: !dirty && !editingTarget && ready && !state.reviewed,
    publish: !dirty && !editingTarget && ready && state.reviewed && state.release?.revision !== state.revision,
  }, blocked);
  const primary = 'studio-button studio-button--primary';
  const quiet = 'studio-button studio-edit-quiet';
  function stageAction(event: ReactMouseEvent<HTMLButtonElement>) {
    if (stage === 'save') return setView(editingTarget ? 'review' : 'original');
    if (stage === 'prepare') {
      setView('review');
      if (status === 'needs_confirmation' || status === 'stale') ask('replace', event.currentTarget);
      else run('prepare', { type: 'prepare', requestId: state.activeRequestId ?? undefined });
      return;
    }
    if (view !== 'review') return setView('review');
    if (stage === 'apply' && state.activeRequestId) run('apply_candidate', { type: 'apply_candidate', requestId: state.activeRequestId });
    if (stage === 'review') run('review');
    if (stage === 'publish') run('publish');
  }
  const primaryLabel = stage === 'save' ? (editingTarget ? (view === 'review' ? 'Salvar tradução' : 'Voltar para salvar tradução')
    : view === 'original' ? 'Salvar rascunho' : 'Voltar para salvar rascunho')
    : stage === 'prepare' ? (status === 'failed' ? 'Tentar preparar novamente' : 'Preparar publicação')
    : stage && view !== 'review' ? 'Revisar tradução'
    : stage === 'apply' ? 'Usar tradução preparada'
    : stage === 'review' ? 'Confirmar revisão da tradução' : 'Publicar nos dois idiomas';
  const submitForm = stage === 'save' ? (editingTarget && view === 'review' ? 'resume-target-editor'
    : !editingTarget && view === 'original' ? 'resume-source-editor' : undefined) : undefined;
  return <div className="studio-panel studio-flow studio-edit-workspace">
    <div className="studio-edit-status">
      {liveRelease ? <p className="studio-resume-status studio-feedback">Publicado em <time className="studio-meta" dateTime={liveRelease.publishedAt}>
        {new Date(liveRelease.publishedAt).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
      </time>.</p> : <p className="studio-resume-status studio-feedback">{state.release ? 'Currículo retirado.' : 'Nenhuma versão publicada.'}</p>}
      <p className="studio-meta">Idioma original: {names[sourceLocale]} · Tradução: {names[targetLocale]}</p>
      <p className="studio-feedback" role="status">{waitingText}</p>
      {dirty && <p>Há alterações ainda não salvas.</p>}
      {message && <p className="studio-feedback" role={message.error ? 'alert' : 'status'} tabIndex={message.focus ? -1 : undefined}
        ref={focusFeedback}>{message.text}</p>}
    </div>
    <EditorTabs<'original' | 'review'> label="Etapas do currículo" selected={view} onSelect={setView} tabs={[
      { id: 'original', label: 'Editar original', content: <form id="resume-source-editor" className="studio-flow"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !editingTarget && !confirmation) run('save_source', { type: 'save_source', locale: sourceLocale, content: cleanLocale(draft) });
        }}>
        <ResumeFields key={sourceLocale} locale={sourceLocale} value={draft} onChange={setDraft}
          disabled={pending || editingTarget || Boolean(confirmation)} />
      </form> },
      { id: 'review', label: 'Tradução e revisão', content: <>
        <div className="studio-edit-heading"><h3>{names[sourceLocale]} → {names[targetLocale]}</h3>
          <p>Compare as duas versões salvas antes de publicar. A publicação atualiza as duas páginas públicas.</p>
        </div>
        {prepared && <details className="studio-inset studio-edit-details">
          <summary>Prévia da tradução preparada</summary>
          <div lang={contentLanguages[targetLocale]}><ResumeContent content={prepared} locale={targetLocale} /></div>
          <p className="studio-meta">A prévia ainda não substituiu o rascunho salvo.</p>
        </details>}
        {editingTarget ? <form id="resume-target-editor" tabIndex={-1} aria-label="Editar tradução" className="studio-flow" onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !confirmation && resumePairCompatible(source, targetDraft)) {
            run('save_target', { type: 'save_target', locale: targetLocale, content: targetDraft });
          }
        }}>
          <ResumeFields locale={targetLocale} value={targetDraft} onChange={setTargetDraft} disabled={pending || Boolean(confirmation)} translation />
          {(working || prepared) && <p className="studio-feedback">Salvar a tradução manual descarta a preparação automática deste rascunho.</p>}
          {hasText(target) && !ready && <p className="studio-feedback">Salvar substitui a tradução anterior. Ela ainda aparece na prévia enquanto você edita.</p>}
          <div className="studio-actions">
            <button type="button" className={quiet} disabled={pending || Boolean(confirmation)}
              onClick={() => { if (!window.confirm('Descartar as alterações não salvas na tradução?')) return; setTargetDraft(undefined); }}>Cancelar edição da tradução</button>
          </div>
        </form> : <div className="studio-actions">
            <button type="button" className={quiet}
              disabled={pending || dirty || editingTarget || Boolean(confirmation) || !sourceReady}
              onClick={() => setTargetDraft(resumePairCompatible(source, target) ? target : emptyTranslation(source))}>Editar tradução manualmente</button>
          </div>}
        <PrivatePreview content={state.content} />
        {state.history.length > 0 && <section aria-labelledby="resume-history">
          <details className="studio-edit-details">
            <summary id="resume-history">Versões anteriores da tradução</summary>
            <p className="studio-feedback">Estas versões estão guardadas no estúdio. Nada é publicado ao consultá-las ou reutilizá-las.</p>
            {state.history.map((entry) => {
              const restored = archivedResumeForManualEdit(sourceLocale, source, entry);
              return <details className="studio-inset" key={entry.id}>
                <summary>{names[entry.locale]} · {new Date(entry.createdAt).toLocaleString('pt-BR', { timeZone: 'UTC' })} (UTC)</summary>
                <div lang={contentLanguages[entry.locale]}><ResumeContent content={entry.content} locale={entry.locale} /></div>
                {restored ? <button type="button" className={quiet}
                  disabled={pending || dirty || editingTarget || Boolean(confirmation)}
                  onClick={() => {
                    setTargetDraft(restored);
                    window.requestAnimationFrame(() => document.getElementById('resume-target-editor')?.focus());
                  }}>Usar como rascunho manual</button>
                  : <p className="studio-feedback">O idioma ou a estrutura não corresponde ao original atual. Você ainda pode copiar o texto acima.</p>}
              </details>;
            })}
          </details>
        </section>}
      </> },
    ]} />
    <div className="studio-edit-actions">
      <p className="studio-feedback" id="resume-publishing">{pending ? 'Salvando…'
        : editingTarget ? 'Salve a tradução manual para continuar a revisão.'
        : dirty ? 'Salve as alterações antes de revisar e publicar.'
        : !sourceReady ? 'Preencha os campos obrigatórios do original para preparar a publicação.'
        : 'Compare os dois idiomas na prévia. A publicação atualiza as duas páginas públicas.'}</p>
      {stage && <button type={submitForm ? 'submit' : 'button'} form={submitForm} className={primary} id="resume-stage-action"
        aria-describedby="resume-publishing" onClick={submitForm ? undefined : stageAction}>{primaryLabel}</button>}
    </div>
    <details className="studio-edit-details">
      <summary>Idioma original e mais opções</summary>
      <label className="studio-field">Idioma original
        <select className="studio-control" value={sourceLocale} disabled={pending || dirty || editingTarget || Boolean(confirmation)}
          onChange={(event) => {
            if (event.target.value === sourceLocale) return;
            if (hasText(source) || hasText(target)) ask('promote', event.currentTarget);
            else run('promote', { type: 'promote', locale: targetLocale });
          }}>
          {languages.map((locale) => <option value={locale} key={locale}
            disabled={locale === targetLocale && hasText(source) && !hasText(target)}>{names[locale]}</option>)}
        </select>
      </label>
      <div className="studio-actions">
        <button type="button" className={quiet + ' studio-button--danger'} disabled={pending || Boolean(confirmation)}
          onClick={(event) => ask('discard', event.currentTarget)}>Descartar rascunho</button>
        {liveRelease && <button type="button" className={quiet + ' studio-button--danger'} disabled={pending || Boolean(confirmation)}
          onClick={(event) => ask('withdraw', event.currentTarget)}>Retirar publicação</button>}
      </div>
    </details>
    {confirmation && <div className="studio-inset studio-edit-confirmation" role="group" aria-labelledby="resume-confirmation">
      <p id="resume-confirmation">{confirmationText[confirmation]}</p>
      <div className="studio-actions">
        <button type="button" className="studio-button" autoFocus onClick={() => {
          setConfirmation(undefined);
          window.requestAnimationFrame(() => {
            if (confirmationTrigger.current?.isConnected) confirmationTrigger.current.focus();
            else document.getElementById('resume-stage-action')?.focus();
          });
        }}>Cancelar</button>
        <button type="button" className="studio-button studio-button--danger" onClick={confirm}>{confirmLabel[confirmation]}</button>
      </div>
    </div>}
  </div>;
}
