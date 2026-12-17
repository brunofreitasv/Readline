'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Revision } from '@/features/articles/types';
import { ApprovalPanel } from '@/features/publishing/approval-panel';
import { publicationPreviewAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';
import { applyReviewSuggestionsAction, cancelReviewAction, loadReviewAction, requestReviewAction } from './review-actions';
import { applyEditorialEdits, safeEvidenceUrl } from './review';
import { coherentReviewSnapshot, editorialSnapshotKey } from './editorial-snapshot';

type Props = {
  revision: Revision; editorBusy: boolean; onRevision: (revision: Revision) => void;
  onApplyingChange: (applying: boolean) => void;
  onPublicationChange: () => void;
};
type ReviewState = Awaited<ReturnType<typeof loadReviewAction>>;
type Finding = ReviewState['findings'][number];
type Snapshot = { state: ReviewState; publication: PublicationPreview } | 'loading' | 'error';

const phaseLabels = { disabled: 'IA não configurada', unavailable: 'Busca de fontes indisponível',
  not_started: 'Não solicitada', pending: 'Em andamento', completed: 'Concluída', failed: 'Não concluída: falha na revisão',
  cancelled: 'Cancelada' };
const categories = { clarity: 'Clareza', structure: 'Estrutura', grammar: 'Gramática', repetition: 'Repetição', argument: 'Argumento' };
const outcomes = { supported: 'Trechos dão suporte', challenged: 'Trechos contradizem', mixed: 'Evidência mista ou com ressalvas',
  insufficient: 'Evidência insuficiente', suggestion: 'Sugestão' };
const relations = { supports: 'Apoio', challenges: 'Contraponto', qualifies: 'Ressalva' };

function EvidenceList({ finding }: { finding: Finding }) {
  return finding.evidence.length > 0 && <ul className="studio-sources">{finding.evidence.map((source) => {
    const url = safeEvidenceUrl(source.url);
    return url && <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{source.title}</a>
      <p className="studio-meta">{source.provenance === 'tavily_snippet' ? 'Trecho retornado pelo Tavily; página integral não verificada' : 'Fonte registrada no histórico'}
        {' · '}<time dateTime={source.consultedAt}>{new Date(source.consultedAt).toLocaleDateString('pt-BR')}</time>
        {source.relation && ' · ' + relations[source.relation]}</p>
      {source.excerpt && <blockquote>{source.excerpt}</blockquote>}
    </li>;
  })}</ul>;
}

export function ReviewPanel({ revision, editorBusy, onRevision, onApplyingChange, onPublicationChange }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const state = typeof snapshot === 'object' ? snapshot.state : null;
  const publication = typeof snapshot === 'object' ? snapshot.publication : null;
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDiff, setShowDiff] = useState(false);
  const [sourceHints, setSourceHints] = useState('');
  const [recheck, setRecheck] = useState(false);
  const request = useRef(0);
  const previousKey = useRef<string | null>(null);
  const activeJobId = state?.active ? state.job?.id : null;
  const active = Boolean(state?.active);

  const refresh = useCallback(async () => {
    const version = ++request.current;
    setRefreshing(true);
    const [review, preview] = await Promise.allSettled([loadReviewAction(revision.id), publicationPreviewAction(revision.id)]);
    if (version !== request.current) return;
    const details = review.status === 'fulfilled' ? review.value : null;
    const candidate = preview.status === 'fulfilled' && preview.value.ok ? preview.value.preview : null;
    const ready = details && candidate && candidate.id === revision.id && candidate.hash === revision.hash
      && coherentReviewSnapshot(details, candidate);
    const nextKey = ready ? editorialSnapshotKey(candidate) : null;
    if (!ready || previousKey.current !== nextKey) {
      setSelected(new Set());
      setShowDiff(false);
    }
    previousKey.current = nextKey;
    setSnapshot(ready ? { state: details, publication: candidate } : 'error');
    setRefreshing(false);
  }, [revision.id, revision.hash]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const current = state?.findings.filter(({ jobId }) => jobId === state.job?.id) ?? [];
  const editorial = current.filter(({ phase }) => phase === 'editorial');
  const factual = current.filter(({ phase }) => phase === 'factual');
  const prior = state?.continuity ?? [];
  const legacy = current.filter(({ phase }) => phase === null);
  const historical = state?.findings.filter((finding) => finding.jobId !== state.job?.id) ?? [];
  const edits = editorial.filter(f => f.decision === null && selected.has(f.id) && typeof f.suggestion === 'string')
    .sort((a, b) => revision.body.indexOf(a.quote) - revision.body.indexOf(b.quote));
  let invalidPreview = false;
  if (showDiff && edits.length) {
    try { applyEditorialEdits(revision.body, edits.map(({ quote, suggestion }) => ({ quote, suggestion: suggestion! }))); }
    catch { invalidPreview = true; }
  }

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await operation();
      await refresh();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setMessage(code === 'REVISION_RELOAD_FAILED' ? 'A revisão pode ter sido salva. Atualize a página para conferir.'
        : code === 'INVALID_REVIEW_OPTIONS' ? 'Informe até três fontes, uma por linha: termo público ou link HTTPS sem parâmetros.'
        : code === 'REVIEW_SEARCH_DISABLED' ? 'A busca de fontes não está configurada.'
        : code === 'REVIEW_ACTIVE' ? 'Já existe uma revisão em andamento com outras opções. Aguarde ou cancele antes de tentar novamente.'
        : code === 'STALE' || code === 'INVALID_SELECTION' ? 'O rascunho ou a revisão mudou. Confira a revisão atual antes de tentar novamente. Seu texto não foi substituído.'
        : 'Não foi possível concluir a ação.');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function copyCorrection(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Sugestão copiada. O rascunho não foi alterado.');
    } catch { setMessage('Não foi possível copiar. Você pode selecionar o texto manualmente.'); }
  }

  function correction(finding: Finding) {
    const text = finding.suggestion;
    if (!text || !finding.evidence.length || (finding.outcome !== 'challenged' && finding.outcome !== 'mixed')) return null;
    return <div className="studio-inset">
      <p>Sugestão de correção para revisar:</p><blockquote>{text}</blockquote>
      <button type="button" className="studio-button" onClick={() => void copyCorrection(text)}>Copiar sugestão</button>
    </div>;
  }

  async function apply() {
    if (editorBusy || busy || active || refreshing || invalidPreview || !showDiff || !edits.length) return;
    onApplyingChange(true);
    try {
      await perform(async () => {
        const result = await applyReviewSuggestionsAction({ revisionId: revision.id, expectedHash: revision.hash, findingIds: edits.map(({ id }) => id) });
        if (!result.ok) throw new Error(result.code);
        onRevision(result.revision);
      });
    } finally {
      onApplyingChange(false);
    }
  }

  return <>
    <section className="studio-panel" aria-labelledby="review-heading">
      <h2 id="review-heading">Revisar artigo</h2>
      <p className="studio-meta">Opcional. A revisão se refere ao rascunho salvo e não altera o texto automaticamente.</p>
      {state?.searchEnabled && <details className="studio-inset">
        <summary>Opções de checagem factual</summary>
        <p className="studio-meta">Até três fontes opcionais, uma por linha: termo de pesquisa público ou link HTTPS sem parâmetros. Esses dados podem ser enviados ao Gemini e ao Tavily. Não inclua informações privadas.</p>
        <label>Fontes para a próxima checagem
          <textarea value={sourceHints} rows={3} maxLength={1056} onChange={event => setSourceHints(event.target.value)}
            disabled={busy || active || editorBusy || refreshing} />
        </label>
        <label className="studio-check">
          <input type="checkbox" checked={recheck} onChange={event => setRecheck(event.target.checked)}
            disabled={busy || active || editorBusy || refreshing} />
          <span>Rechecar também fatos já avaliados</span>
        </label>
      </details>}
      <div className="studio-actions">
        <button className="studio-button" type="button" disabled={busy || editorBusy || active || refreshing || !state?.enabled}
          onClick={() => void perform(async () => {
            const result = await requestReviewAction(revision.id, { sources: sourceHints, recheck });
            if (!result.ok) throw new Error(result.code);
            setSelected(new Set());
            setShowDiff(false);
            setSourceHints('');
            setRecheck(false);
          })}>Solicitar revisão</button>
        {activeJobId && <button className="studio-button" type="button" disabled={busy || refreshing}
          onClick={() => void perform(() => cancelReviewAction(activeJobId))}>Cancelar revisão</button>}
      </div>
      {active && <p className="studio-feedback" role="status">Aguarde ou cancele a revisão para poder publicar.</p>}
      {message && <p className="studio-feedback" role="status">{message}</p>}

      <div className="studio-stack studio-panel-divider">
        <h3>Revisão editorial</h3>
        <p className="studio-meta" role="status">{state ? phaseLabels[state.editorialStatus] : 'Estado da revisão não disponível'}
          {state?.editorialStatus === 'completed' && !editorial.length ? ' · Nenhuma sugestão nesta revisão' : ''}</p>
        {editorial.length > 0 && <ol className="studio-findings">{editorial.map(finding => <li key={finding.id}>
          <p>{finding.editorialCategory ? categories[finding.editorialCategory] : 'Sugestão'}</p>
          <blockquote>{finding.quote}</blockquote>
          <p>{finding.explanation}</p>
          <p>{finding.suggestion === '' ? 'Sugestão: remover o trecho.' : 'Sugestão: ' + finding.suggestion}</p>
          {finding.decision === 'accepted' ? <p className="studio-meta">Aplicada</p>
            : finding.decision === null && <label className="studio-check">
              <input type="checkbox" checked={selected.has(finding.id)} disabled={busy || editorBusy || active || refreshing}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected(current => {
                    const next = new Set(current);
                    if (checked) next.add(finding.id); else next.delete(finding.id);
                    return next;
                  });
                  setShowDiff(false);
                }} /> <span>Selecionar: {finding.quote}</span>
            </label>}
        </li>)}</ol>}
        {edits.length > 0 && <button type="button" className="studio-button" disabled={editorBusy || busy || active || refreshing}
          aria-expanded={showDiff} aria-controls="review-diff" onClick={() => setShowDiff(!showDiff)}>Prévia das alterações ({edits.length})</button>}
        {showDiff && edits.length > 0 && <div className="studio-inset studio-review-diff" id="review-diff">
          <h4>Prévia das alterações selecionadas</h4>
          {invalidPreview ? <p role="status">Esses trechos não podem ser aplicados juntos. Ajuste a seleção.</p>
            : <><ol className="studio-findings">{edits.map(edit => <li key={edit.id}>
              <p>Antes:</p><pre className="studio-plain-preview"><del>{edit.quote}</del></pre>
              <p>Depois:</p><pre className="studio-plain-preview">{edit.suggestion === '' ? 'Trecho removido' : <ins>{edit.suggestion}</ins>}</pre>
            </li>)}</ol>
            <button className="studio-button studio-button--primary" type="button" disabled={editorBusy || busy || active || refreshing}
              onClick={() => void apply()}>Aplicar e salvar nova revisão</button></>}
        </div>}
      </div>

      <div className="studio-stack studio-panel-divider">
        <h3>Checagem factual</h3>
        <p className="studio-meta" role="status">{!state ? 'Estado da checagem não disponível'
          : state.factualStatus !== 'completed' ? phaseLabels[state.factualStatus]
          : !factual.length && !prior.length ? 'Checagem concluída · Nenhuma afirmação verificável identificada'
          : 'Checagem concluída · Não equivale à verificação integral do artigo'}</p>
        {factual.length > 0 && <ol className="studio-findings">{factual.map(finding => <li key={finding.id}>
          <p>{finding.outcome ? outcomes[finding.outcome] : 'Resultado inconclusivo'}</p>
          <blockquote>{finding.quote}</blockquote>
          <p>{finding.explanation}</p>
          <EvidenceList finding={finding} />
          {correction(finding)}
        </li>)}</ol>}
        {prior.length > 0 && <details className="studio-inset" open={prior.some(f => f.outcome !== 'supported') || undefined}>
          <summary>Resultados de checagens anteriores ({prior.length})</summary>
          <p className="studio-meta">Não foram verificados novamente nesta revisão. Se o contexto mudou, releia antes de publicar.</p>
          <ol className="studio-findings">{prior.map(finding => <li key={finding.id}>
            <p>{outcomes[finding.outcome]}{finding.contextChanged && ' · Contexto alterado'}</p>
            <blockquote>{finding.quote}</blockquote><p>{finding.explanation}</p>
            <EvidenceList finding={finding} />
            {!finding.contextChanged && correction(finding)}
          </li>)}</ol>
        </details>}
      </div>
      {legacy.length > 0 && <div className="studio-stack studio-panel-divider">
        <h3>Apontamentos desta revisão (formato antigo)</h3>
        <ul className="studio-findings">{legacy.map(finding => <li key={finding.id}>
          <blockquote>{finding.quote}</blockquote><p>{finding.explanation}</p><EvidenceList finding={finding} />
        </li>)}</ul>
      </div>}
      {historical.length > 0 && <details className="studio-panel-divider">
        <summary>Apontamentos anteriores deste rascunho</summary>
        <ul className="studio-findings">{historical.map(finding => <li key={finding.id}>
          <blockquote>{finding.quote}</blockquote><p>{finding.explanation}</p><EvidenceList finding={finding} />
        </li>)}</ul>
      </details>}
    </section>
    {publication && <ApprovalPanel preview={publication} publishDisabled={editorBusy || busy || refreshing}
      reviewActive={active} factualStatus={state?.factualStatus} onPublicationChange={onPublicationChange} onFindingsChange={refresh} />}
    {snapshot === 'loading' && <p className="studio-meta" role="status">Carregando publicação…</p>}
    {snapshot === 'error' && <div className="studio-feedback"><p role="status">Não foi possível sincronizar a revisão e a publicação.</p>
      <button className="studio-button" type="button" disabled={refreshing} onClick={() => void refresh()}>Atualizar revisão e prévia</button>
    </div>}
  </>;
}
