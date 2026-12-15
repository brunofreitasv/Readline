'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Revision } from '@/features/articles/types';
import { jobStatusLabels } from '@/features/jobs/types';
import { ApprovalPanel } from '@/features/publishing/approval-panel';
import { REVIEW_LIMITS } from './contracts';
import { cancelReviewAction, decideFindingAction, loadReviewAction, requestReviewAction } from './review-actions';
import { findingStatusLabels, safeEvidenceUrl } from './review';

type Props = {
  revision: Revision; editorBusy: boolean; revisionReadOnly?: boolean; onRevision: (revision: Revision) => void;
  onApplyingChange: (applying: boolean) => void;
  onPublicationChange: () => void;
};
type ReviewState = Awaited<ReturnType<typeof loadReviewAction>>;

const categoryLabels = { fact: 'Afirmação factual', experiment: 'Resultado experimental', opinion: 'Opinião' };
const relationLabels = { supports: 'Apoio', challenges: 'Contraponto', qualifies: 'Ressalva' };

function findingLabel(finding: ReviewState['findings'][number]) {
  if (finding.evidence.some((source) => source.relation === 'supports') &&
      finding.evidence.some((source) => source.relation === 'challenges')) return 'Perspectivas divergentes';
  if (finding.category !== 'fact' && finding.status === 'supported') return 'Alinhamento com fontes consultadas';
  if (finding.category !== 'fact' && finding.status === 'contradicted') return 'Divergência com fontes consultadas';
  return findingStatusLabels[finding.status];
}

export function ReviewPanel({ revision, editorBusy, revisionReadOnly = false, onRevision, onApplyingChange, onPublicationChange }: Props) {
  const [state, setState] = useState<ReviewState | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const active = state?.job?.status === 'queued' || state?.job?.status === 'running';
  const currentJob = state?.job;
  const refresh = useCallback(async () => setState(await loadReviewAction(revision.id)), [revision.id]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    loadReviewAction(revision.id).then((result) => {
      if (active) setState(result);
    }).catch(() => {
      if (active) setMessage('Não foi possível carregar a revisão.');
    });
    return () => { active = false; mounted.current = false; };
  }, [revision.id]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh().catch(() => setMessage('Não foi possível atualizar a revisão.')), 5000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await operation();
      await refresh();
    } catch (error) {
      const detail = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? ` (${error.message})` : '';
      setMessage(detail === ' (TRANSLATION_INTEGRITY)'
        ? 'A sugestão altera números ou elementos protegidos do original (TRANSLATION_INTEGRITY).'
        : `Não foi possível concluir a ação${detail}.`);
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, decision: 'accepted' | 'rejected') {
    if (decision === 'accepted') onApplyingChange(true);
    try {
      await perform(async () => {
        const result = await decideFindingAction(id, decision);
        if (!result.ok) throw new Error(result.code);
        if (result.revision && mounted.current) onRevision(result.revision);
      });
    } finally {
      if (decision === 'accepted') onApplyingChange(false);
    }
  }

  return <>
    <section className="studio-panel" aria-labelledby="review-heading">
      <h2 id="review-heading">Revisão fundamentada</h2>
      <p>A revisão busca referências, contrapontos e ressalvas para até {REVIEW_LIMITS.claims} ideias ou afirmações.</p>
      {state && !state.enabled && <p className="studio-feedback" role="status">Configure Gemini, Tavily e o orçamento para ativar a revisão com pesquisa.</p>}
      <div className="studio-actions">
        <button className="studio-button studio-button--primary" type="button" disabled={busy || editorBusy || revisionReadOnly || active || !state?.enabled} onClick={() => void perform(async () => {
          const result = await requestReviewAction(revision.id);
          if (!result.ok) throw new Error(result.code);
        })}>Solicitar revisão</button>
        {active && currentJob && <button className="studio-button" type="button" disabled={busy}
          onClick={() => void perform(() => cancelReviewAction(currentJob.id))}>Cancelar revisão</button>}
      </div>
      {state?.job && <p className="studio-feedback" role="status">{jobStatusLabels[state.job.status]} · {state.job.steps} etapas concluídas{state.job.errorCode ? ` (${state.job.errorCode})` : ''}</p>}
      {message && <p className="studio-feedback" role="status">{message}</p>}
      {state?.findings.length ? <div className="studio-stack studio-panel-divider">
        <h3>Apontamentos</h3>
        <ol className="studio-findings">
          {state.findings.map((finding) => <li key={finding.id}>
            <div className="studio-stack">
              <p>{categoryLabels[finding.category]} · {findingLabel(finding)}</p>
              {finding.quote && <blockquote>{finding.quote}</blockquote>}
              {finding.explanation && <p>{finding.explanation}</p>}
              {finding.suggestion && <p>Sugestão de substituição: {finding.suggestion}</p>}
              {finding.evidence.length > 0 && <div className="studio-stack">
                <h4>Fontes</h4>
                <ul className="studio-sources">{finding.evidence.map((source) => {
                  const url = safeEvidenceUrl(source.url);
                  return url && <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{source.title}</a>{' '}
                    <time className="studio-meta" dateTime={source.consultedAt}>{new Date(source.consultedAt).toLocaleDateString('pt-BR')}</time>
                    {source.relation && <p>{relationLabels[source.relation]}</p>}
                    {source.excerpt && <blockquote>{source.excerpt}</blockquote>}
                  </li>;
                })}</ul>
              </div>}
              {finding.decision ? <p className="studio-feedback" role="status">{finding.decision === 'accepted' ? 'Sugestão aceita' : 'Apontamento recusado'}</p> : <div className="studio-actions">
                {finding.suggestion && <button className="studio-button studio-button--primary" type="button" disabled={busy || editorBusy || revisionReadOnly}
                  onClick={() => void decide(finding.id, 'accepted')}>Aceitar sugestão</button>}
                <button className="studio-button" type="button" disabled={busy} onClick={() => void decide(finding.id, 'rejected')}>Recusar apontamento</button>
              </div>}
            </div>
          </li>)}
        </ol>
      </div> : null}
    </section>
    {state?.preview && !editorBusy && <ApprovalPanel preview={state.preview} publishDisabled={revisionReadOnly} onPublicationChange={onPublicationChange} />}
  </>;
}
