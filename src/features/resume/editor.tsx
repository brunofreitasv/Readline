'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { Locale } from '@/features/articles/types';
import { updateResume } from './actions';
import { reconcileResumeWithdrawal } from './editor-state';
import { localizedPublishSchema, resumeLimits, type LocalizedResume, type ResumeCommand } from './schema';
import type { ResumeStudioState } from './service';
import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';
import { resumeCopy } from './studio-copy';

const contentLanguages = { pt: 'pt-BR', en: 'en-US' };

function TextField({ label, value, onChange, lang, maxLength = 160 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; lang: string;
}) {
  return <label className="studio-field">{label}<input className="studio-control" value={value}
    maxLength={maxLength} lang={lang} onChange={(event) => onChange(event.target.value)} /></label>;
}

function Months({ start, end, onChange, t }: {
  t: ReturnType<typeof resumeCopy>;
  start?: string; end?: string; onChange: (patch: { start?: string; end?: string }) => void;
}) {
  return <div className="studio-resume-pair">
    <label className="studio-field">{t("Início (AAAA-MM)")}<input className="studio-control" value={start ?? ''}
      maxLength={7} onChange={(event) => onChange({ start: event.target.value || undefined })} /></label>
    <label className="studio-field">{t("Fim (AAAA-MM)")}<input className="studio-control" value={end ?? ''}
      maxLength={7} onChange={(event) => onChange({ end: event.target.value || undefined })} /></label>
  </div>;
}

function ResumeFields({ locale, value, onChange, disabled, t }: {
  t: ReturnType<typeof resumeCopy>;
  locale: Locale; value: LocalizedResume; onChange: (value: LocalizedResume) => void; disabled: boolean;
}) {
  const change = (patch: Partial<LocalizedResume>) => onChange({ ...value, ...patch });
  const edit = <K extends 'experience' | 'education' | 'skills'>(key: K, index: number, patch: Partial<LocalizedResume[K][number]>) => {
    const list = value[key].map((entry, position) => position === index ? { ...entry, ...patch } : entry);
    change({ [key]: list });
  };
  return <fieldset disabled={disabled} className="studio-fieldset studio-edit-group studio-resume-fields">
    <legend>{t("Conteúdo")}</legend>
    <section className="studio-edit-section"><h2>{t("Resumo")}</h2>
    <label className="studio-field">{t("Resumo profissional")}<textarea className="studio-control" lang={contentLanguages[locale]}
      rows={4} maxLength={1200} value={value.summary}
      onChange={(event) => change({ summary: event.target.value })} /></label>

    </section>
    <section className="studio-edit-section"><h2>{t("Experiência")}</h2>
    {value.experience.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>{t("Experiência")} {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField lang={contentLanguages[locale]} label={t("Cargo")} value={entry.role} onChange={(role) => edit('experience', index, { role })} />
        <TextField lang={contentLanguages[locale]} label={t("Organização")} value={entry.organization} onChange={(organization) => edit('experience', index, { organization })} />
      </div>
      <Months t={t} start={entry.start} end={entry.end} onChange={(patch) =>
        edit('experience', index, { ...patch, ...('start' in patch ? { start: patch.start ?? '' } : {}) })} />
      <label className="studio-field">{t("Destaques (um por linha)")}<textarea className="studio-control" lang={contentLanguages[locale]}
        rows={3} value={entry.highlights.join('\n')}
        onChange={(event) => edit('experience', index, { highlights: event.target.value.split('\n') })} /></label>
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ experience: value.experience.filter((_, position) => index !== position) })}>{t("Remover experiência")} {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.experience.length >= resumeLimits.experience}
      onClick={() => change({ experience: [...value.experience, { role: '', organization: '', start: '', highlights: [] }] })}>{t("Adicionar experiência")}</button>

    </section>
    <section className="studio-edit-section"><h2>{t("Formação")}</h2>
    {value.education.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>{t("Formação")} {index + 1}</legend>
      <div className="studio-resume-pair">
        <TextField lang={contentLanguages[locale]} label={t("Qualificação")} value={entry.qualification} onChange={(qualification) => edit('education', index, { qualification })} />
        <TextField lang={contentLanguages[locale]} label={t("Instituição")} value={entry.institution} onChange={(institution) => edit('education', index, { institution })} />
      </div>
      <Months t={t} start={entry.start} end={entry.end} onChange={(patch) => edit('education', index, patch)} />
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ education: value.education.filter((_, position) => index !== position) })}>{t("Remover formação")} {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.education.length >= resumeLimits.education}
      onClick={() => change({ education: [...value.education, { qualification: '', institution: '' }] })}>{t("Adicionar formação")}</button>

    </section>
    <section className="studio-edit-section"><h2>{t("Competências")}</h2>
    {value.skills.map((entry, index) => <fieldset key={index} className="studio-fieldset studio-inset">
      <legend>{t("Grupo de competências")} {index + 1}</legend>
      <TextField lang={contentLanguages[locale]} label={t("Nome do grupo")} value={entry.label} onChange={(label) => edit('skills', index, { label })} />
      <label className="studio-field">{t("Competências (uma por linha)")}<textarea className="studio-control" lang={contentLanguages[locale]}
        rows={3} value={entry.skills.join('\n')}
        onChange={(event) => edit('skills', index, { skills: event.target.value.split('\n') })} /></label>
      <button type="button" className="studio-button studio-edit-quiet" onClick={() =>
        change({ skills: value.skills.filter((_, position) => index !== position) })}>{t("Remover grupo")} {index + 1}</button>
    </fieldset>)}
    <button type="button" className="studio-button" disabled={value.skills.length >= resumeLimits.skills}
      onClick={() => change({ skills: [...value.skills, { label: '', skills: [] }] })}>{t("Adicionar grupo")}</button>
    </section>
  </fieldset>;
}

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

type Confirmation = { action: 'discard' | 'withdraw' };

export function ResumeEditor({ initial, interfaceLocale = 'pt' }: {
  initial: ResumeStudioState; interfaceLocale?: InterfaceLocale;
}) {
  const t = resumeCopy(interfaceLocale);
  const notices = {
    save: t("Rascunho salvo."),
    discard: t("Rascunho descartado."),
    publish: t("Currículo publicado."),
    withdraw: t("Currículo retirado."),
  };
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
      if (!window.confirm(resumeCopy(interfaceLocale)("Sair e perder as alterações não salvas?"))) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guardNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guardNavigation, true);
    };
  }, [dirty, interfaceLocale]);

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
              text: t("Currículo retirado. Outra aba alterou o rascunho salvo. Copie suas alterações abaixo antes de recarregar esta página."),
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
        setMessage({ text: t("Não foi possível atualizar o currículo. Tente novamente."), error: true, focus: true });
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
    ? t("Descartar o rascunho atual? A versão publicada não muda.")
    : t("Retirar o currículo do site? Seu rascunho não muda.");
  return <div className="studio-panel studio-flow studio-edit-workspace">
    <div className="studio-edit-status">
      {live ? <p className="studio-resume-status studio-feedback">{t("Publicado em")} <time className="studio-meta" dateTime={live.publishedAt}>
        {new Date(live.publishedAt).toLocaleDateString(interfaceLanguageTag(interfaceLocale), { timeZone: 'UTC' })}
      </time>.</p> : <p className="studio-resume-status studio-feedback">{state.release ? t("Currículo retirado.") : t("Nenhuma versão publicada.")}</p>}
      {dirty && <p>{t("Há alterações ainda não salvas.")}</p>}
      {message && <p className="studio-feedback" role={message.error ? 'alert' : 'status'} tabIndex={message.focus ? -1 : undefined}
        ref={focusFeedback}>{message.text}</p>}
    </div>

    <form id="resume-source-editor" className="studio-flow" onSubmit={(event) => {
      event.preventDefault();
      if (!blocked && needsSave) run({ action: 'save', revision: state.revision, content: cleanLocale(draft) });
    }}>
      <ResumeFields t={t} locale={sourceLocale} value={draft} onChange={setDraft} disabled={pending || !!confirmation} />
    </form>
    <div className="studio-edit-actions">
      <p className="studio-feedback" id="resume-publishing">{pending ? t("Atualizando…")
        : conflict ? t("A edição desta aba não pode mais ser salva. Copie o texto e recarregue.")
        : dirty ? t("Salve as alterações antes de publicar.")
        : !savedReady ? t("Preencha os campos obrigatórios do currículo para publicar.")
        : withdrawnSame ? t("Salve um novo rascunho para publicar novamente.")
        : canPublish ? t("A versão salva será publicada apenas no idioma original.")
        : t("O rascunho salvo já está publicado.")}</p>
      {needsSave && <button type="submit" form="resume-source-editor" className="studio-button studio-button--primary"
        id="resume-stage-action" aria-describedby="resume-publishing" disabled={blocked}>{t("Salvar rascunho")}</button>}
      {canPublish && <button type="button" className="studio-button studio-button--primary" id="resume-stage-action"
        aria-describedby="resume-publishing" disabled={blocked} onClick={() => run({ action: 'publish', revision: state.revision })}>{t("Publicar currículo")}</button>}
    </div>

    <details className="studio-edit-details">
      <summary>{t("Mais opções")}</summary>
      <div className="studio-actions">
        <button type="button" className={quiet + ' studio-button--danger'} disabled={blocked || (!dirty && !hasText(draft))}
          onClick={(event) => ask({ action: 'discard' }, event.currentTarget)}>{t("Descartar rascunho")}</button>
        {live && <button type="button" className={quiet + ' studio-button--danger'} disabled={blocked}
          onClick={(event) => ask({ action: 'withdraw' }, event.currentTarget)}>{t("Retirar publicação")}</button>}
      </div>
    </details>
    {confirmation && <div className="studio-inset studio-edit-confirmation" role="group" aria-labelledby="resume-confirmation">
      <p id="resume-confirmation">{confirmText}</p>
      <div className="studio-actions">
        <button type="button" className="studio-button" autoFocus onClick={() => {
          setConfirmation(undefined);
          window.requestAnimationFrame(() => confirmationTrigger.current?.focus());
        }}>{t("Cancelar")}</button>
        <button type="button" className="studio-button studio-button--danger"
          onClick={() => {
            if (confirmation.action === 'discard') run({ action: 'discard', revision: state.revision });
            if (confirmation.action === 'withdraw' && live) run({ action: 'withdraw', revision: live.revision, publishedAt: live.publishedAt });
          }}>{confirmation.action === 'discard' ? t("Confirmar descarte") : t("Confirmar retirada")}</button>
      </div>
    </div>}

  </div>;
}
