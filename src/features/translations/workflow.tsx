'use client';

import { useEffect, useState } from 'react';
import { saveRevisionAction } from '@/features/articles/actions';
import type { Revision, RevisionInput } from '@/features/articles/types';
import { confirmArticlePairAction, readTranslationAction, requestTranslationAction } from './actions';
import { oppositeLocale } from './direction';
import { localeLabel, TranslationPanel } from './panel';

type State = Awaited<ReturnType<typeof readTranslationAction>>;
export function TranslationWorkflow({ source, editorBusy, onDirtyChange, onPairConfirmed, publicationVersion }: {
  source: Revision;
  editorBusy: boolean;
  publicationVersion: number;
  onDirtyChange: (dirty: boolean) => void;
  onPairConfirmed: () => void;
}) {
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<{ input: RevisionInput; expectedId: string | null } | null>(null);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const locale = oppositeLocale(source.locale);
  const target = localeLabel[locale];
  const active = state?.status === 'queued' || state?.status === 'running';

  useEffect(() => {
    let disposed = false;
    async function poll() {
      try {
        const latest = await readTranslationAction(source.articleId, source.id);
        if (!disposed) setState(latest);
      } catch {
        if (!disposed) setMessage('Não foi possível carregar a preparação. Atualize a página antes de continuar.');
      }
    }
    void poll();
    const timer = active ? window.setInterval(() => void poll(), 4000) : undefined;
    return () => { disposed = true; window.clearInterval(timer); };
  }, [active, source.articleId, source.id, publicationVersion]);

  async function prepare(replace = false) {
    if (!state || working || active || draft || editorBusy) return;
    setWorking(true);
    setMessage('');
    try {
      const result = await requestTranslationAction(source.id, state.target?.id ?? null, replace);
      if (!result.ok) {
        setMessage(`Não foi possível preparar (${result.code}). Atualize a página para rever as versões.`);
      } else setState(result);
    } catch {
      setMessage('Não foi possível preparar a publicação.');
    } finally {
      setWorking(false);
    }
  }

  function edit() {
    if (!state || working || editorBusy || draft || active) return;
    const previous = state.target;
    setDraft({ expectedId: previous?.id ?? null, input: {
      articleId: source.articleId, locale, sourceRevisionId: source.id, title: previous?.title ?? '',
      body: previous?.body ?? '', slug: previous?.slug ?? source.slug, tags: source.tags,
    } });
    onDirtyChange(true);
    setMessage('');
  }

  async function save() {
    if (!state || !draft || working || active || editorBusy) return;
    setWorking(true);
    try {
      const saved = await saveRevisionAction(draft.input, draft.expectedId);
      setState({ ...state, target: saved, status: 'ready', reviewed: false, job: null });
      setDraft(null);
      onDirtyChange(false);
      onPairConfirmed(); // Invalidate cached approval of any previous target.
      setMessage('Tradução salva. Confirme a revisão das duas versões antes de publicar.');
    } catch {
      setMessage('Não foi possível salvar. Confira a estrutura e os elementos protegidos ou copie o texto antes de atualizar a página.');
    } finally {
      setWorking(false);
    }
  }

  async function confirm() {
    if (state?.status !== 'ready' || !state.target || draft || editorBusy || working) return;
    setWorking(true);
    setMessage('');
    try {
      const result = await confirmArticlePairAction(source.id, state.target.id, source.hash, state.target.hash);
      if (!result.ok) setMessage('As versões mudaram. Atualize a página e revise as duas novamente.');
      else {
        setState({ ...state, reviewed: true });
        onPairConfirmed();
        setMessage('Versões revisadas. Você já pode aprovar e publicar cada idioma separadamente.');
      }
    } catch {
      setMessage('Não foi possível confirmar a revisão das duas versões.');
    } finally {
      setWorking(false);
    }
  }

  return <section className="studio-panel" aria-labelledby="translation-heading">
    <h2 id="translation-heading">Preparação · {localeLabel[source.locale]} → {target}</h2>
    <div className="studio-actions">
      <button className="studio-button studio-button--primary" type="button" disabled={!state || active || working || !!draft || editorBusy}
        onClick={() => void prepare()}>Preparar publicação</button>
      {state?.status === 'needs_confirmation' && <button className="studio-button studio-button--danger" type="button"
        disabled={working || !!draft || editorBusy}
        onClick={() => { if (window.confirm('Criar outro rascunho de tradução? A versão manual permanece no histórico.')) void prepare(true); }}>
        Preparar e substituir tradução manual
      </button>}
      {!draft && <button className="studio-button" type="button" disabled={!state || active || working || editorBusy} onClick={edit}>Editar tradução manualmente</button>}
    </div>
    {active && <p className="studio-feedback" role="status">{state?.status === 'queued' ? 'Tradução em fila.' : 'Tradução em andamento.'}</p>}
    {state?.status === 'needs_confirmation' && <p className="studio-feedback" role="status">A tradução manual está desatualizada. Revise-a manualmente ou confirme a substituição.</p>}
    {state?.status === 'stale' && <p className="studio-feedback" role="status">A tradução está desatualizada. Prepare uma versão atual.</p>}
    {state?.status === 'failed' && <p className="studio-feedback" role="status">A preparação falhou{state.job?.errorCode ? ` (${state.job.errorCode})` : ''}. Tente novamente ou edite manualmente.</p>}
    {state && <ul className="studio-meta" aria-label="Publicação por idioma">
      {[source, { id: state.target?.id, locale }].map((revision) => {
        const published = state.published[revision.locale];
        return <li key={revision.locale}>{localeLabel[revision.locale]}: {published
          ? published === revision.id ? 'versão atual publicada' : 'versão anterior publicada'
          : 'não publicado'}</li>;
      })}
    </ul>}
    <TranslationPanel source={source} target={draft?.input ?? state?.target ?? null} editing={!!draft} disabled={working || active || editorBusy}
      onEdit={(field, value) => setDraft((current) => current && ({ ...current, input: { ...current.input, [field]: value } }))} />
    <div className="studio-actions studio-panel-divider">
      {draft ? <>
        <button className="studio-button studio-button--primary" type="button" disabled={working || active || editorBusy || !draft.input.title.trim()} onClick={() => void save()}>Salvar versão em {target.toLowerCase()}</button>
        <button className="studio-button" type="button" disabled={working} onClick={() => {
          if (!window.confirm('Descartar as alterações da tradução?')) return;
          setDraft(null); onDirtyChange(false);
        }}>Descartar alterações</button>
      </> : state?.status === 'ready' && <>
        <button className="studio-button studio-button--primary" type="button" disabled={working || editorBusy || state.reviewed}
          onClick={() => void confirm()}>Confirmar revisão das duas versões</button>
        {state.reviewed && <p role="status">As duas versões foram revisadas.</p>}
      </>}
    </div>
    {message && <p className="studio-feedback" role="status">{message}</p>}
  </section>;
}
