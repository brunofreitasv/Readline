'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { approveBufferPreviewAction, consultBufferAction, readArticleDistributionAction, retryBufferPreviewAction } from './actions';
import { bufferReceiptView } from './receipt-view';
import { BufferPreviewEditor } from './preview-editor';
import { formatStudioTime } from '@/lib/studio-time';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { bufferDashboard, channelServiceLabels, distributionCopy, distributionValidationCopy, formatDistributionCheck, type DistributionCopyKey } from './studio-copy';
import type { ArticleDistribution, BufferConsultResult, BufferErrorCode, DestinationStatus, DistributionDestination, DistributionEvent,
  DistributionMode } from './types';

const labels: Record<DestinationStatus, DistributionCopyKey> = {
  pending: 'Na fila', generating: 'Gerando prévia', awaiting_approval: 'Aguardando sua aprovação',
  ready: 'Pronto para enviar ao Buffer', armed: 'Envio ao Buffer em andamento', draft: 'Rascunho no Buffer · não publicado',
  scheduled: 'Agendado no Buffer', sending: 'Buffer enviando ao canal', sent: 'Publicado no canal',
  error: 'Falha na distribuição', uncertain: 'Resultado incerto', skipped: 'Não distribuído', retired: 'Distribuição encerrada',
};
const guidance: Partial<Record<BufferErrorCode, DistributionCopyKey>> = {
  AI_UNAVAILABLE: 'O gerador de prévias está indisponível. Confira a configuração de IA.',
  BUDGET_EXCEEDED: 'O limite de IA impediu a geração da prévia.',
  INVALID_PREVIEW: 'A geração não pôde concluir as prévias. Edite a cópia ou gere outra prévia.',
  PREVIEW_FAILED: 'Não foi possível gerar uma prévia.',
  ATTEMPTS_EXHAUSTED: 'As tentativas antes do envio foram esgotadas.',
  PROVIDER_BLOCKED: 'Confira a chave e o estado do canal nas configurações.',
  PROVIDER_REJECTED: 'O Buffer recusou a solicitação. Confira o canal no Buffer.',
  PROVIDER_POST_ERROR: 'O Buffer informou uma falha na postagem.',
  STALE_INTENT: 'A publicação ou a seleção de canais mudou antes do envio.',
};

const consultationMessages: Record<BufferConsultResult, DistributionCopyKey> = {
  updated: 'Recibo do Buffer atualizado.',
  unavailable: 'Consulta indisponível para este canal.',
  limited: 'Aguarde antes de consultar o Buffer novamente.',
  failed: 'Não foi possível consultar o Buffer. O último recibo foi mantido.',
};

export function ArticleDistributionStatus({ distribution, published, runtimeMode, onApprove, approving, onRetryPreview,
  onConsult, consulting, consultFeedback, onPreviewSaved }: {
  distribution: ArticleDistribution; published: boolean; runtimeMode?: DistributionMode | null;
  onApprove: (destination: DistributionDestination) => void; approving: string | null; onRetryPreview?: (eventId: string) => void;
  onConsult?: (destination: DistributionDestination) => void; consulting?: string | null;
  onPreviewSaved?: () => Promise<void>;
  consultFeedback?: { key: string; result: BufferConsultResult } | null;
}) {
  const locale = useInterfaceLocale();
  const t = distributionCopy(locale);
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const current = distribution.events.find(event => event.current);
  const retryEvent = published && current?.canRetryPreview === true &&
    (runtimeMode === undefined || current.destinations.every(destination => destination.mode === runtimeMode)) ? current : null;
  const retryChannel = retryEvent?.destinations.find(item => item.status === 'error') ?? retryEvent?.destinations[0];
  const previous = distribution.events.filter(event => !event.current && !event.legacy && event.destinations.length);
  const hasExternalEffects = previous.some(event => event.destinations.some(destination =>
    destination.armedAt || destination.providerStatus || ['armed', 'uncertain', 'draft', 'scheduled', 'sending', 'sent'].includes(destination.status)));

  function rows(event: DistributionEvent, canApprove: boolean) {
    return <ul className="studio-distribution-list studio-distribution-destinations">{event.destinations.map(destination => {
      const receipt = bufferReceiptView(destination);
      const genericHint = destination.errorCode && guidance[destination.errorCode];
      const errorHint = destination.validationReason ? distributionValidationCopy(destination.validationReason, locale, destination.validationField)
        : genericHint && t(genericHint);
      const key = `${destination.eventId}:${destination.channelId}`;
      const isExternalApproval = receipt.hasExternalApproval;
      const canConsult = receipt.canConsult && runtimeMode !== null && onConsult;
      const modeMatches = runtimeMode === undefined || runtimeMode === destination.mode;
      const approve = canApprove && destination.status === 'awaiting_approval' && destination.requiresApproval &&
        !destination.armedAt && destination.providerStatus === null && Boolean(destination.previewText && destination.previewHash) &&
        modeMatches;
      const editable = canApprove && modeMatches && destination.canEditPreview && !destination.armedAt &&
        destination.providerStatus === null;
      const canEdit = editable && Boolean(event.locale && event.canonicalUrl);
      return <li className="studio-inset studio-distribution-card" key={key}>
        <div className="studio-distribution-card-heading">
          <h4>{channelServiceLabels[destination.service]} · {destination.channelName}</h4>
          <p className="studio-meta">{t(destination.removedFromBuffer ? "Removido do Buffer" : isExternalApproval ? "Aguardando aprovação no Buffer" : labels[destination.status])}</p>
        </div>
        {isExternalApproval && <p className="studio-meta">{t("Ainda não publicado no canal.")}</p>}
        {receipt.scheduledAt && <p className="studio-meta">{t("Previsto em")} <time dateTime={receipt.scheduledAt}>{formatStudioTime(receipt.scheduledAt, locale)}</time></p>}
        {receipt.sentAt && <p className="studio-meta">{t("Confirmado em")} <time dateTime={receipt.sentAt}>{formatStudioTime(receipt.sentAt, locale)}</time></p>}
        {destination.checkedAt && destination.providerStatus && <p className="studio-meta">{t("Última consulta bem-sucedida")} <time dateTime={destination.checkedAt}>{formatStudioTime(destination.checkedAt, locale)}</time></p>}
        {destination.status === 'uncertain' && <p>{t("Resultado incerto. Confira no Buffer antes de publicar novamente.")}{' '}
          {t("Sem identificador confirmado. Procure o item pelo canal no Buffer.")}</p>}
        {receipt.showBufferLink && <p><a href={bufferDashboard} target="_blank" rel="noreferrer">{t("Abrir Buffer")} · {destination.channelName}</a></p>}
        {canConsult && <button type="button" className="studio-button" disabled={Boolean(consulting) || approving !== null}
          onClick={() => canConsult(destination)}>{consulting === key ? t("Consultando Buffer…") : t("Consultar Buffer")}</button>}
        {consultFeedback?.key === key && <p className="studio-feedback" role="status">{t(consultationMessages[consultFeedback.result])}</p>}
        {destination.status === 'awaiting_approval' && !isExternalApproval && runtimeMode !== undefined && runtimeMode !== destination.mode &&
          <p className="studio-meta">{t("A conexão ou o modo do servidor mudou. Esta prévia não pode ser aprovada neste modo.")}</p>}
        {errorHint && <p className="studio-meta">{errorHint}</p>}
        {editable && !canEdit && destination.validationReason !== 'canonical_url_invalid' &&
          <p className="studio-meta">{t('O link canônico não pôde ser validado.')}</p>}
        {receipt.postLink && <a href={receipt.postLink} target="_blank" rel="noreferrer">{t("Ver publicação no canal")}</a>}
        {(destination.previewText || canEdit || editing.has(key)) && <BufferPreviewEditor destination={destination} event={event}
          canEdit={canEdit} canApprove={approve} approvalPending={approving === key}
          disabled={approving !== null || Boolean(consulting)} onApprove={() => onApprove(destination)}
          onSaved={onPreviewSaved} onEditingChange={open => setEditing(previous => {
            const next = new Set(previous);
            if (open) next.add(key); else next.delete(key);
            return next;
          })} />}
        {retryEvent && retryChannel === destination && onRetryPreview && <div>
          <button type="button" className="studio-button"
            disabled={approving !== null || Boolean(consulting) || [...editing].some(item => item.startsWith(retryEvent.eventId + ':'))}
            onClick={() => onRetryPreview(retryEvent.eventId)}>
            {approving === retryEvent.eventId ? t("Recolocando na fila…") : t("Tentar gerar prévia novamente")}
          </button>
        </div>}
      </li>;
    })}</ul>;
  }

  return <>
    {current && !current.legacy && current.destinations.length > 0 ? rows(current, published)
      : <p className="studio-meta">{current ? current.legacy ? t("Esta publicação é anterior à integração com Buffer.")
        : t("Não há canais de distribuição para esta publicação.") : t("Não há distribuição ativa para este artigo.")}</p>}
    {previous.length > 0 && <details className="studio-distribution-history">
      <summary>{t("Distribuição de versões anteriores")} <span className="studio-meta">({previous.length})</span></summary>
      <div className="studio-distribution-history-list">
        {hasExternalEffects && <p className="studio-meta">{t("Retirar do blog não remove rascunhos, agendamentos ou publicações externas. Confira o Buffer se precisar removê-los.")}</p>}
        {previous.map(event => <details className="studio-distribution-previous" key={event.eventId}>
          <summary>{t("Publicação")} {event.publicationVersion} <span className="studio-meta">· {formatDistributionCheck(event.publishedAt, locale)}</span></summary>
          {rows(event, false)}
        </details>)}
      </div>
    </details>}
  </>;
}

const activeStatuses = new Set<DestinationStatus>(['pending', 'generating', 'ready', 'armed']);
const distributionReadCache = new Map<string, { at: number; result: Awaited<ReturnType<typeof readArticleDistributionAction>> }>();
const distributionReadPending = new Map<string, Promise<Awaited<ReturnType<typeof readArticleDistributionAction>>>>();

export const distributionRefreshEvent = 'readline:refresh-distribution';

export async function readArticleDistributionShared(articleId: string, fresh = false) {
  const cached = distributionReadCache.get(articleId);
  if (!fresh && cached && Date.now() - cached.at < 7000) return cached.result;
  const pending = distributionReadPending.get(articleId);
  if (pending) return pending;
  const request = readArticleDistributionAction(articleId).then(result => {
    distributionReadCache.set(articleId, { at: Date.now(), result });
    return result;
  }).finally(() => distributionReadPending.delete(articleId));
  distributionReadPending.set(articleId, request);
  return request;
}

export function ArticleDistributionPanel({ articleId, published }: {
  articleId: string; published: boolean;
}) {
  const locale = useInterfaceLocale();
  const t = distributionCopy(locale);
  const request = useRef(0);
  const [current, setCurrent] = useState<{ distribution: ArticleDistribution; runtimeMode: DistributionMode | null } | null>(null);
  const [error, setError] = useState(false);
  const [message, setMessage] = useState<DistributionCopyKey | ''>('');
  const [approving, setApproving] = useState<string | null>(null);
  const [consulting, setConsulting] = useState<string | null>(null);
  const [consultFeedback, setConsultFeedback] = useState<{ key: string; result: BufferConsultResult } | null>(null);
  const read = useCallback(async () => {
    const version = ++request.current;
    try {
      const result = await readArticleDistributionShared(articleId, true);
      if (version !== request.current) return;
      if (!result.ok) throw new Error();
      setCurrent({ distribution: result.distribution, runtimeMode: result.runtimeMode });
      setError(false);
    } catch {
      if (version === request.current) setError(true);
    }
  }, [articleId]);

  const invalidatePendingRead = useCallback(() => { ++request.current; }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void read(), 0);
    return () => {
      window.clearTimeout(timer);
      invalidatePendingRead();
    };
  }, [invalidatePendingRead, read]);

  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<string>).detail === articleId) void read();
    };
    window.addEventListener(distributionRefreshEvent, refresh);
    return () => window.removeEventListener(distributionRefreshEvent, refresh);
  }, [articleId, read]);

  const working = published && current?.runtimeMode && current.distribution.events.some(event => event.current &&
    event.destinations.some(item => item.mode === current.runtimeMode && activeStatuses.has(item.status)));
  useEffect(() => {
    if (!working || error) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [error, read, working]);

  async function approve(destination: DistributionDestination) {
    if (!destination.previewHash) return;
    setApproving(`${destination.eventId}:${destination.channelId}`);
    setMessage('');
    try {
      const result = await approveBufferPreviewAction({
        eventId: destination.eventId, channelId: destination.channelId, previewHash: destination.previewHash,
        version: destination.previewVersion,
      });
      setMessage(result.ok ? "Prévia aprovada. Isso ainda não confirma uma publicação externa."
        : result.code === 'STALE_PREVIEW' ? "A prévia mudou ou não está mais disponível. Confira o estado atual."
        : "Não foi possível aprovar a prévia.");
      await read();
    } catch {
      setMessage("Não foi possível confirmar a aprovação. Confira o estado atual.");
      await read();
    } finally { setApproving(null); }
  }

  async function retryPreview(eventId: string) {
    setApproving(eventId);
    setMessage('');
    try {
      const result = await retryBufferPreviewAction(eventId);
      setMessage(result.ok ? "Geração da prévia colocada na fila novamente."
        : result.code === 'STALE_PREVIEW' ? "Esta prévia não pode mais ser gerada novamente. Confira o estado atual."
        : "Não foi possível colocar a geração da prévia na fila.");
      await read();
    } catch {
      setMessage("Não foi possível confirmar a nova tentativa.");
      await read();
    } finally { setApproving(null); }
  }

  async function consult(destination: DistributionDestination) {
    const key = destination.eventId + ':' + destination.channelId;
    setConsulting(key);
    setConsultFeedback(null);
    try {
      const result = await consultBufferAction(destination.eventId, destination.channelId);
      setConsultFeedback({ key, result });
      if (result === 'updated' || result === 'unavailable') await read();
    } catch {
      setConsultFeedback({ key, result: 'failed' });
    } finally { setConsulting(null); }
  }

  return <div className="studio-distribution studio-panel-divider" aria-labelledby="article-distribution-title">
    <h3 id="article-distribution-title">{t("Andamento da distribuição")}</h3>
    {!current && !error && <p className="studio-meta" role="status">{t("Consultando distribuição…")}</p>}
    {current && <ArticleDistributionStatus distribution={current.distribution} runtimeMode={current.runtimeMode}
      published={published} onApprove={destination => void approve(destination)} approving={error ? 'unavailable' : approving}
      onRetryPreview={eventId => void retryPreview(eventId)} onConsult={destination => void consult(destination)}
      consulting={consulting} consultFeedback={consultFeedback} onPreviewSaved={read} />}
    {error && <p className="studio-feedback" role="status">{t("Não foi possível consultar a distribuição.")}</p>}
    {(error || current && current.distribution.events.some(item => item.destinations.length)) &&
      <div className="studio-actions">
        <button type="button" className="studio-button" onClick={() => void read()}>{t("Recarregar dados do Readline")}</button>
      </div>}
    {message && <p className="studio-feedback" role="status">{t(message)}</p>}
  </div>;
}
