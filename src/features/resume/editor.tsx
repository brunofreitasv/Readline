'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { Locale } from '@/features/articles/types';
import { updateResume } from './actions';
import { reconcileResumeWithdrawal } from './editor-state';
import { localizedDraftSchema, localizedPublishSchema, resumeLimits, type LocalizedResume, type ResumeCommand } from './schema';
import { ResumeContent } from './resume-content';
import type { ResumeStudioState } from './service';

const languages = ['pt', 'en'] as const;
const names = { pt: 'Português', en: 'Inglês' };
const contentLanguages = { pt: 'pt-BR', en: 'en-US' };

function TextField({ label, value, onChange, lang, maxLength = 160 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; lang: string;
}) {
  return <label className="studio-field">{label}<input className="studio-control" value={value}
    maxLength={maxLength} lang={lang} onChange={(event) => onChange(event.target.value)} /></label>;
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

function ResumeFields({ locale, value, onChange, disabled }: {
  locale: Locale; value: LocalizedResume; onChange: (value: LocalizedResume) => void; disabled: boolean;
}) {
  const change = (patch: Partial<LocalizedResume>) => onChange({ ...value, ...patch });
  const edit = <K extends 'experience' | 'education' | 'skills'>(key: K, index: number, patch: Partial<LocalizedResume[K][number]>) => {
    const list = value[key].map((entry, position) => position === index ? { ...entry, ...patch } : entry);
    change({ [key]: list });
  };
  return <fieldset disabled={disabled} className="studio-fieldset studio-edit-group studio-resume-fields">
    <legend>Original · {names[locale]}</legend>
    <section className="studio-edit-section"><h2>Resumo</h2>
    <label className="studio-field">Resumo profissional<textarea className="studio-control" lang={contentLanguages[locale]}
      rows={4} maxLength={1200} value={value.summary}
      onChange={(event) => change({ summary: event.target.value })} /></label>

    </section>
    <section className="studio-edit-section"><h2>Experiência</h2>
    {value.experience.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Experiência {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField lang={contentLanguages[locale]} label="Cargo" value={entry.role} onChange={(role) => edit('experience', index, { role })} />
        <TextField lang={contentLanguages[locale]} label="Organização" value={entry.organization} onChange={(organization) => edit('experience', index, { organization })} />
      </div>
      <Months start={entry.start} end={entry.end} onChange={(patch) =>
        edit('experience', index, { ...patch, ...('start' in patch ? { start: patch.start ?? '' } : {}) })} />
      <label className="studio-field">Destaques (um por linha)<textarea className="studio-control" lang={contentLanguages[locale]}
        rows={3} value={entry.highlights.join('\n')}
        onChange={(event) => edit('experience', index, { highlights: event.target.value.split('\n') })} /></label>
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ experience: value.experience.filter((_, position) => index !== position) })}>Remover experiência {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.experience.length >= resumeLimits.experience}
      onClick={() => change({ experience: [...value.experience, { role: '', organization: '', start: '', highlights: [] }] })}>Adicionar experiência</button>

    </section>
    <section className="studio-edit-section"><h2>Formação</h2>
    {value.education.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Formação {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField lang={contentLanguages[locale]} label="Qualificação" value={entry.qualification} onChange={(qualification) => edit('education', index, { qualification })} />
        <TextField lang={contentLanguages[locale]} label="Instituição" value={entry.institution} onChange={(institution) => edit('education', index, { institution })} />
      </div>
      <Months start={entry.start} end={entry.end} onChange={(patch) => edit('education', index, patch)} />
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ education: value.education.filter((_, position) => index !== position) })}>Remover formação {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.education.length >= resumeLimits.education}
      onClick={() => change({ education: [...value.education, { qualification: '', institution: '' }] })}>Adicionar formação</button>

    </section>
    <section className="studio-edit-section"><h2>Competências</h2>
    {value.skills.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>Grupo de competências {index + 1}</legend>
      <TextField lang={contentLanguages[locale]} label="Nome do grupo" value={entry.label} onChange={(label) => edit('skills', index, { label })} />
      <label className="studio-field">Competências (uma por linha)<textarea className="studio-control" lang={contentLanguages[locale]}
        rows={3} value={entry.skills.join('\n')}
        onChange={(event) => edit('skills', index, { skills: event.target.value.split('\n') })} /></label>
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ skills: value.skills.filter((_, position) => index !== position) })}>Remover grupo {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.skills.length >= resumeLimits.skills}
      onClick={() => change({ skills: [...value.skills, { label: '', skills: [] }] })}>Adicionar grupo</button>
    </section>
  </fieldset>;
}

const notices = {
  save: 'Rascunho salvo.',
  discard: 'Rascunho descartado.',
  publish: 'Currículo publicado.',
  withdraw: 'Currículo retirado.',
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

function hasText(value: LocalizedResume) {
  return Boolean(value.summary || value.experience.length || value.education.length || value.skills.length);
}

function ArchiveContent({ locale, content }: { locale: Locale; content: unknown }) {
  return <div lang={contentLanguages[locale]}>{localizedDraftSchema.safeParse(content).success
    ? <ResumeContent content={content as LocalizedResume} locale={locale} />
    : <pre className="studio-archive-text">{JSON.stringify(content, null, 2)}</pre>}
  </div>;
}

type Confirmation = { action: 'discard' | 'withdraw' };

export function ResumeEditor({ initial }: { initial: ResumeStudioState }) {
  const [state, setState] = useState(initial);
  const [draft, setDraft] = useState(initial.content);
  const [pending, startTransition] = useTransition();
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean; focus: boolean }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const confirmationTrigger = useRef<HTMLElement>(null);
  const sourceLocale = state.sourceLocale;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.content);
  const focusFeedback = useCallback((feedback: HTMLParagraphElement | null) => {
    if (message?.focus) feedback?.focus();
  }, [message]);

  useEffect(() => {
    if (!dirty) return;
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
  }, [dirty]);

  function run(command: Exclude<ResumeCommand, { action: 'status' }>) {
    setConfirmation(undefined);
    setMessage(undefined);
    startTransition(async () => {
      try {
        const result = await updateResume(command);
        if (!result.ok) { setMessage({ text: result.message, error: true, focus: true }); return; }
        if (command.action === 'withdraw') {
          const reconciled = reconcileResumeWithdrawal(state, draft, result.state);
          setState(reconciled.state);
          setDraft(reconciled.draft);
          setConflict(reconciled.conflict);
          if (reconciled.conflict) {
            setMessage({
              text: 'Currículo retirado. Outra aba alterou o rascunho salvo. Copie suas alterações abaixo antes de recarregar esta página.',
              error: true, focus: true,
            });
            return;
          }
        } else {
          setState(result.state);
          setDraft(result.state.content);
        }
        setMessage({ text: notices[command.action], error: false, focus: command.action !== 'save' });
      } catch {
        setMessage({ text: 'Não foi possível atualizar o currículo. Tente novamente.', error: true, focus: true });
      }
    });
  }

  function ask(value: Confirmation, trigger: HTMLElement) {
    confirmationTrigger.current = trigger;
    setConfirmation(value);
  }

  const live = state.release && !state.release.withdrawnAt ? state.release : null;
  const withdrawnSame = !!state.release?.withdrawnAt && state.release.revision === state.revision;
  const savedReady = localizedPublishSchema.safeParse(state.content).success;
  const needsSave = dirty || (withdrawnSame && savedReady);
  const canPublish = !needsSave && savedReady && !(live?.canonicalOnly && live.revision === state.revision);
  const blocked = pending || !!confirmation || conflict;
  const quiet = 'studio-button studio-edit-quiet';
  const confirmText = confirmation?.action === 'discard'
    ? 'Descartar o rascunho atual? A versão publicada não muda.'
    : 'Retirar o currículo do site? Seu rascunho não muda.';
  const legacyLocales = languages.filter((locale) => {
    const content = state.legacyDrafts?.[locale];
    const parsed = localizedDraftSchema.safeParse(content);
    return content !== undefined && (parsed.success ? hasText(parsed.data) : content !== null);
  });

  return <div className="studio-panel studio-flow studio-edit-workspace">
    <div className="studio-edit-status">
      {live ? <p className="studio-resume-status studio-feedback">Publicado em <time className="studio-meta" dateTime={live.publishedAt}>
        {new Date(live.publishedAt).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
      </time>.</p> : <p className="studio-resume-status studio-feedback">{state.release ? 'Currículo retirado.' : 'Nenhuma versão publicada.'}</p>}
      {dirty && <p>Há alterações ainda não salvas.</p>}
      {message && <p className="studio-feedback" role={message.error ? 'alert' : 'status'} tabIndex={message.focus ? -1 : undefined}
        ref={focusFeedback}>{message.text}</p>}
    </div>

    <form id="resume-source-editor" className="studio-flow" onSubmit={(event) => {
      event.preventDefault();
      if (!blocked && needsSave) run({ action: 'save', revision: state.revision, content: cleanLocale(draft) });
    }}>
      <ResumeFields locale={sourceLocale} value={draft} onChange={setDraft} disabled={pending || !!confirmation} />
    </form>
    <div className="studio-edit-actions">
      <p className="studio-feedback" id="resume-publishing">{pending ? 'Atualizando…'
        : conflict ? 'A edição desta aba não pode mais ser salva. Copie o texto e recarregue.'
        : dirty ? 'Salve as alterações antes de publicar.'
        : !savedReady ? 'Preencha os campos obrigatórios do currículo para publicar.'
        : withdrawnSame ? 'Salve um novo rascunho para publicar novamente.'
        : canPublish ? 'A versão salva será publicada apenas no idioma original.'
        : 'O rascunho salvo já está publicado.'}</p>
      {needsSave && <button type="submit" form="resume-source-editor" className="studio-button studio-button--primary"
        id="resume-stage-action" aria-describedby="resume-publishing" disabled={blocked}>Salvar rascunho</button>}
      {canPublish && <button type="button" className="studio-button studio-button--primary" id="resume-stage-action"
        aria-describedby="resume-publishing" disabled={blocked} onClick={() => run({ action: 'publish', revision: state.revision })}>Publicar currículo</button>}
    </div>

    <details className="studio-edit-details">
      <summary>Mais opções</summary>
      <div className="studio-actions">
        <button type="button" className={quiet + ' studio-button--danger'} disabled={blocked || (!dirty && !hasText(draft))}
          onClick={(event) => ask({ action: 'discard' }, event.currentTarget)}>Descartar rascunho</button>
        {live && <button type="button" className={quiet + ' studio-button--danger'} disabled={blocked}
          onClick={(event) => ask({ action: 'withdraw' }, event.currentTarget)}>Retirar publicação</button>}
      </div>
    </details>
    {confirmation && <div className="studio-inset studio-edit-confirmation" role="group" aria-labelledby="resume-confirmation">
      <p id="resume-confirmation">{confirmText}</p>
      <div className="studio-actions">
        <button type="button" className="studio-button" autoFocus onClick={() => {
          setConfirmation(undefined);
          window.requestAnimationFrame(() => confirmationTrigger.current?.focus());
        }}>Cancelar</button>
        <button type="button" className="studio-button studio-button--danger"
          onClick={() => {
            if (confirmation.action === 'discard') run({ action: 'discard', revision: state.revision });
            if (confirmation.action === 'withdraw' && live) run({ action: 'withdraw', revision: live.revision, publishedAt: live.publishedAt });
          }}>{confirmation.action === 'discard' ? 'Confirmar descarte' : 'Confirmar retirada'}</button>
      </div>
    </div>}

    {(state.release || legacyLocales.length > 0 || state.history.length > 0) && <details className="studio-edit-details">
      <summary>Conteúdo anterior (privado)</summary>
      <p className="studio-feedback">As versões abaixo estão disponíveis apenas no estúdio para consulta e cópia.</p>
      {state.release && <details className="studio-inset">
        <summary>{state.release.withdrawnAt ? 'Versão retirada do site' : 'Versão publicada no site'}</summary>
        {languages.map((locale) => {
          const content = state.release?.content[locale];
          return content && <section key={locale} lang={contentLanguages[locale]}>
            <h3>{names[locale]}</h3>
            <ResumeContent content={content} locale={locale} />
          </section>;
        })}
      </details>}
      {legacyLocales.map((locale) => <details className="studio-inset" key={locale}>
        <summary>Rascunho antigo · {names[locale]}</summary>
        <ArchiveContent locale={locale} content={state.legacyDrafts?.[locale]} />
      </details>)}
      {state.history.map((entry) => <details className="studio-inset" key={entry.id}>
        <summary>{names[entry.locale]} · {new Date(entry.createdAt).toLocaleString('pt-BR', { timeZone: 'UTC' })} (UTC)</summary>
        <ArchiveContent locale={entry.locale} content={entry.content} />
      </details>)}
    </details>}
  </div>;
}
