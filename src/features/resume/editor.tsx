'use client';

import { useId, useState, useTransition, type KeyboardEvent } from 'react';
import type { Locale } from '@/features/articles/types';
import { updateResume } from './actions';
import { publishSchema, resumeLimits, type LocalizedResume, type ResumeDraft } from './schema';
import { ResumeContent } from './resume-content';
import type { ResumeAction, ResumeStudioState } from './service';

const languages = ['pt', 'en'] as const;
const names = { pt: 'Português', en: 'Inglês' };
const contentLanguages = { pt: 'pt-BR', en: 'en-US' };

function TextField({ label, value, onChange, maxLength = 160 }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number;
}) {
  return <label>{label}<input value={value} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} /></label>;
}

function Months({ start, end, onChange }: {
  start?: string; end?: string; onChange: (patch: { start?: string; end?: string }) => void;
}) {
  return <div className="resume-fields-pair">
    <label>Início (AAAA-MM)<input value={start ?? ''} maxLength={7} onChange={(event) => onChange({ start: event.target.value || undefined })} /></label>
    <label>Fim (AAAA-MM)<input value={end ?? ''} maxLength={7} onChange={(event) => onChange({ end: event.target.value || undefined })} /></label>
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
  return <fieldset disabled={disabled} className="resume-language-fields">
    <legend>{names[locale]}</legend>
    <label>Resumo profissional<textarea rows={4} maxLength={1200} value={value.summary}
      onChange={(event) => change({ summary: event.target.value })} /></label>

    <h2>Experiência</h2>
    {value.experience.map((entry, index) => <fieldset key={index} className="resume-entry-fields">
      <legend>Experiência {index + 1}</legend>
      <div className="resume-fields-pair">
        <TextField label="Cargo" value={entry.role} onChange={(role) => edit('experience', index, { role })} />
        <TextField label="Organização" value={entry.organization} onChange={(organization) => edit('experience', index, { organization })} />
      </div>
      <Months start={entry.start} end={entry.end} onChange={(patch) => edit('experience', index, patch)} />
      <label>Destaques (um por linha)<textarea rows={3} value={entry.highlights.join('\n')}
        onChange={(event) => edit('experience', index, { highlights: event.target.value.split('\n') })} /></label>
    </fieldset>)}
    <button type="button" className="resume-secondary" disabled={value.experience.length >= resumeLimits.experience}
      onClick={() => change({ experience: [...value.experience, { role: '', organization: '', start: '', highlights: [] }] })}>Adicionar experiência</button>

    <h2>Formação</h2>
    {value.education.map((entry, index) => <fieldset key={index} className="resume-entry-fields">
      <legend>Formação {index + 1}</legend>
      <div className="resume-fields-pair">
        <TextField label="Qualificação" value={entry.qualification} onChange={(qualification) => edit('education', index, { qualification })} />
        <TextField label="Instituição" value={entry.institution} onChange={(institution) => edit('education', index, { institution })} />
      </div>
      <Months start={entry.start} end={entry.end} onChange={(patch) => edit('education', index, patch)} />
    </fieldset>)}
    <button type="button" className="resume-secondary" disabled={value.education.length >= resumeLimits.education}
      onClick={() => change({ education: [...value.education, { qualification: '', institution: '' }] })}>Adicionar formação</button>

    <h2>Competências</h2>
    {value.skills.map((entry, index) => <fieldset key={index} className="resume-entry-fields">
      <legend>Grupo de competências {index + 1}</legend>
      <TextField label="Nome do grupo" value={entry.label} onChange={(label) => edit('skills', index, { label })} />
      <label>Competências (uma por linha)<textarea rows={3} value={entry.skills.join('\n')}
        onChange={(event) => edit('skills', index, { skills: event.target.value.split('\n') })} /></label>
    </fieldset>)}
    <button type="button" className="resume-secondary" disabled={value.skills.length >= resumeLimits.skills}
      onClick={() => change({ skills: [...value.skills, { label: '', skills: [] }] })}>Adicionar grupo</button>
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
  return <section className="resume-preview" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>Prévia do rascunho salvo</h2>
    <p>Visível apenas no estúdio.</p>
    <div role="tablist" aria-label="Idioma da prévia" className="resume-tabs">
      {languages.map((language) => <button key={language} type="button" role="tab" id={`${id}-tab-${language}`}
        aria-selected={locale === language} aria-controls={`${id}-panel-${language}`} tabIndex={locale === language ? 0 : -1}
        onKeyDown={move} onClick={() => setLocale(language)}>{names[language]}</button>)}
    </div>
    {languages.map((language) => <div key={language} role="tabpanel" id={`${id}-panel-${language}`}
      aria-labelledby={`${id}-tab-${language}`} lang={contentLanguages[language]} tabIndex={0} hidden={locale !== language}>
      {content[language].summary || content[language].experience.length || content[language].education.length || content[language].skills.length
        ? <ResumeContent content={content[language]} locale={language} />
        : <p>{language === 'pt' ? 'Ainda não há conteúdo neste rascunho.' : 'This draft has no content yet.'}</p>}
    </div>)}
  </section>;
}

const notices: Record<ResumeAction, string> = {
  save: 'Rascunho salvo.', discard: 'Rascunho descartado.', review: 'Revisão do inglês confirmada.',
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

export function ResumeEditor({ initial }: { initial: ResumeStudioState }) {
  const [state, setState] = useState(initial);
  const [draft, setDraft] = useState(initial.content);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [confirmation, setConfirmation] = useState<'discard' | 'withdraw'>();
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.content);
  const ready = publishSchema.safeParse(state.content).success;
  const liveRelease = state.release && !state.release.withdrawnAt ? state.release : null;
  function run(action: ResumeAction) {
    setConfirmation(undefined);
    setMessage(undefined);
    startTransition(async () => {
      try {
        const result = await updateResume(action, action === 'withdraw' && liveRelease ? liveRelease.revision : state.revision,
          action === 'save' ? { pt: cleanLocale(draft.pt), en: cleanLocale(draft.en) } : undefined);
        if (!result.ok) { setMessage({ text: result.message, error: true }); return; }
        setState(result.state);
        // Withdrawal operates on the published release and leaves local edits in place.
        if (action !== 'withdraw') setDraft(result.state.content);
        setMessage({ text: notices[action], error: false });
      } catch {
        setMessage({ text: 'Não foi possível atualizar o currículo. Tente novamente.', error: true });
      }
    });
  }

  return <>
    {liveRelease ? <p>Publicado em <time dateTime={liveRelease.publishedAt}>
      {new Date(liveRelease.publishedAt).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
    </time>.</p> : <p>{state.release ? 'Currículo retirado.' : 'Nenhuma versão publicada.'}</p>}
    <form className="resume-editor" onSubmit={(event) => { event.preventDefault(); if (!pending) run('save'); }}>
      <div className="resume-editor-grid">
        {languages.map((locale) => <ResumeFields key={locale} locale={locale} value={draft[locale]}
          onChange={(value) => setDraft((current) => ({ ...current, [locale]: value }))} disabled={pending} />)}
      </div>
      <div className="resume-actions">
        <button type="submit" disabled={pending}>Salvar rascunho</button>
        <button type="button" className="resume-secondary" disabled={pending} onClick={() => setConfirmation('discard')}>Descartar rascunho</button>
        <button type="button" className="resume-secondary" disabled={pending || dirty || !ready || state.reviewed}
          onClick={() => run('review')}>Confirmar revisão do inglês</button>
        <button type="button" disabled={pending || dirty || !ready || !state.reviewed || state.release?.revision === state.revision}
          onClick={() => run('publish')}>Publicar nos dois idiomas</button>
        {liveRelease && <button type="button" className="resume-secondary" disabled={pending} onClick={() => setConfirmation('withdraw')}>Retirar publicação</button>}
      </div>
      {confirmation && <div className="resume-confirmation">
        <p>{confirmation === 'discard'
          ? 'Descartar os rascunhos em português e inglês? A versão publicada permanece disponível.'
          : 'Retirar o currículo público nos dois idiomas?'}</p>
        <button type="button" onClick={() => run(confirmation)}>{confirmation === 'discard' ? 'Confirmar descarte' : 'Confirmar retirada'}</button>{' '}
        <button type="button" className="resume-secondary" onClick={() => setConfirmation(undefined)}>Cancelar</button>
      </div>}
      {dirty ? <p>Salve as alterações antes de revisar e publicar.</p>
        : !ready ? <p>Preencha o resumo dos dois idiomas para revisar e publicar.</p>
          : !state.reviewed ? <p>Compare os dois idiomas na prévia e confirme a revisão do inglês. A publicação atualiza as duas páginas públicas.</p>
            : <p>Revisão confirmada. A publicação atualiza as duas páginas públicas.</p>}
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </form>
    <PrivatePreview content={state.content} />
  </>;
}
