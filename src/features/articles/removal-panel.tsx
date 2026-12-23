'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { changeArticleLifecycle, confirmBufferRemovalAbsence } from './actions';

type RemovalChannel = {
  id: string; name: string;
  state: 'pending' | 'cancelled' | 'manual_network_removal' | 'needs_verification' | 'verified_by_owner';
  publicationVersion?: number; publishedAt?: string; verifiedAt?: string | null; verificationPostId?: string | null;
};

export type ArticleRemoval = {
  intent: 'archive' | 'delete'; finished: boolean; title: string | null; locale: 'pt' | 'en' | null;
  manualChannels: string[];
  receiptsUnavailable?: boolean;
  canRestore?: boolean;
  channels: RemovalChannel[];
};

const pt = {
  archive: 'Artigo arquivado', pendingDelete: 'Exclusão pendente', deleted: 'Artigo excluído',
  back: 'Ver artigos arquivados', private: 'O artigo está fora do blog e não pode gerar novos envios.',
  privateRestore: 'Restaurar traz o artigo de volta como rascunho privado. Não republica no blog nem envia ao Buffer.',
  autoCleanup: 'A limpeza no Buffer continua em segundo plano, mesmo se você restaurar o rascunho.',
  restoreBlocked: 'A restauração fica disponível quando as pendências de distribuição forem resolvidas.',
  gone: 'O texto e o histórico foram apagados do Readline.', destinations: 'Distribuição por canal',
  receiptsUnavailable: 'Os recibos de distribuição não estão neste banco. O artigo continua arquivado e não pode ser restaurado ou excluído por aqui.',
  pending: 'Cancelamento ainda não confirmado', cancelled: 'Remoção confirmada no Buffer', manual_network_removal: 'Remover na própria rede',
  verified_by_owner: 'Ausência confirmada por você', publication: 'Publicação', receipt: 'ID do post no Buffer',
  verify: 'Confirmar ausência no Buffer', verifyTitle: 'Confirmar ausência deste envio?',
  verifyBody: 'No canal indicado, confira a fila, os rascunhos e as aprovações no Buffer. Só confirme se este envio específico não estiver em nenhuma dessas listas.',
  attest: 'Conferi: o envio não está no Buffer',
  attestSaved: 'Confirmação registrada para este envio. A exclusão continua quando não houver outras pendências.',
  attestStale: 'Este envio está em processamento ou mudou de estado. Atualize o status antes de tentar novamente.',
  needs_verification: 'Verificação necessária', retry: 'Tentar novamente', refresh: 'Atualizar status',
  retryQueued: 'Nova verificação solicitada.', restore: 'Restaurar como rascunho', remove: 'Excluir definitivamente',
  confirm: 'Excluir este artigo definitivamente?', confirmBody: 'O texto e o histórico serão apagados sem volta depois de resolver as pendências no Buffer.',
  manual: 'Posts já publicados precisam ser removidos na própria rede. A remoção no Buffer não apaga da rede.',
  cancel: 'Cancelar', failed: 'Não foi possível concluir a solicitação. Tente novamente.', waiting: 'Aguarde…',
};
const en: typeof pt = {
  archive: 'Article archived', pendingDelete: 'Deletion pending', deleted: 'Article deleted',
  back: 'View archived articles', private: 'The article is off the blog and cannot be distributed again.',
  privateRestore: 'Restoring brings back a private draft. It does not republish the article or send it to Buffer.',
  autoCleanup: 'Buffer cleanup continues in the background, even if you restore the draft.',
  restoreBlocked: 'Restoring becomes available once pending distribution is resolved.',
  gone: 'Readline deleted the article text and history.', destinations: 'Distribution by channel',
  receiptsUnavailable: 'Distribution receipts are not in this database. The article stays archived and cannot be restored or deleted here.',
  pending: 'Cancellation not yet confirmed', cancelled: 'Removal confirmed in Buffer', manual_network_removal: 'Remove on the social network',
  verified_by_owner: 'Absence confirmed by you', publication: 'Publication', receipt: 'Buffer post ID',
  verify: 'Confirm absence from Buffer', verifyTitle: 'Confirm this post is absent?',
  verifyBody: 'Check the queue, drafts and approvals for this channel in Buffer. Only confirm if this specific post is absent from all three lists.',
  attest: 'I checked: this post is not in Buffer',
  attestSaved: 'Confirmation recorded for this post. Deletion continues once all other items are resolved.',
  attestStale: 'This post is being processed or its status changed. Refresh the status before trying again.',
  needs_verification: 'Verification required', retry: 'Retry cleanup', refresh: 'Refresh status',
  retryQueued: 'Another check was requested.', restore: 'Restore as draft', remove: 'Delete permanently',
  confirm: 'Permanently delete this article?', confirmBody: 'The article text and history are permanently deleted after pending Buffer posts are resolved.',
  manual: 'Remove published posts directly on the social network. Removing a post from Buffer does not remove it from the network.',
  cancel: 'Cancel', failed: 'Could not submit the request. Try again.', waiting: 'Please wait…',
};

export function ArticleRemovalPanel({ articleId, removal }: { articleId: string; removal: ArticleRemoval }) {
  const locale = useInterfaceLocale();
  const labels = locale === 'en' ? en : pt;
  const dateFormat = new Intl.DateTimeFormat(interfaceLanguageTag(locale), {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
  });
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const verifyDialog = useRef<HTMLDialogElement>(null);
  const verifyCancel = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<RemovalChannel | null>(null);
  const [verifyError, setVerifyError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [failed, setFailed] = useState(false);
  const deletion = removal.intent === 'delete';
  const canRestore = !deletion && (removal.canRestore ?? (removal.finished && !removal.receiptsUnavailable));
  const title = deletion ? removal.finished ? labels.deleted : labels.pendingDelete : labels.archive;

  async function act(intent: 'delete' | 'restore' | 'retry') {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setFeedback('');
    try {
      await changeArticleLifecycle(articleId, intent);
      if (intent === 'retry') setFeedback(labels.retryQueued);
      if (intent === 'delete') dialog.current?.close();
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function openVerification(channel: RemovalChannel) {
    setSelected(channel);
    setVerifyError('');
    setFeedback('');
    verifyDialog.current?.showModal();
    verifyCancel.current?.focus();
  }

  async function attestAbsence() {
    if (busy || !selected?.verificationPostId) return;
    setBusy(true);
    setVerifyError('');
    try {
      const recorded = await confirmBufferRemovalAbsence(articleId, selected.id, selected.verificationPostId);
      if (!recorded) {
        setVerifyError(labels.attestStale);
        return;
      }
      verifyDialog.current?.close();
      setFeedback(labels.attestSaved);
      router.refresh();
    } catch {
      setVerifyError(labels.failed);
    } finally {
      setBusy(false);
    }
  }

  function publicationInfo(channel: RemovalChannel) {
    if (!channel.publicationVersion) return null;
    return <>{labels.publication} {channel.publicationVersion}{channel.publishedAt && <> · <time dateTime={channel.publishedAt}>
      {dateFormat.format(new Date(channel.publishedAt))}</time> (Brasília)</>}</>;
  }

  return <main id="studio-content" className="shell studio-main studio-flow" tabIndex={-1}>
    <Link href="/studio?status=archived">{labels.back}</Link>
    <section className="studio-panel studio-flow">
      <h1>{title}</h1>
      {removal.title && <p lang={removal.locale ?? undefined}><strong>{removal.title}</strong></p>}
      <p>{deletion && removal.finished ? labels.gone : labels.private}</p>
      <p>{labels.manual}</p>
      {!deletion && <p id="article-restore-info">{canRestore ? labels.privateRestore :
        removal.receiptsUnavailable ? labels.receiptsUnavailable : labels.restoreBlocked}</p>}
      {canRestore && !removal.finished && <p className="studio-meta">{labels.autoCleanup}</p>}
      {removal.channels.length > 0 && <div className="studio-stack">
        <h2>{labels.destinations}</h2>
        <ul className="studio-checklist studio-stack">{removal.channels.map(channel => <li key={channel.id}>
          <div className="studio-stack">
            <div>
              <strong>{channel.name}</strong> · {labels[channel.state]}
              {channel.publicationVersion && <p className="studio-meta">{publicationInfo(channel)}</p>}
              {channel.verifiedAt && <p className="studio-meta"><time dateTime={channel.verifiedAt}>
                {dateFormat.format(new Date(channel.verifiedAt))}</time> (Brasília)</p>}
            </div>
            {deletion && !removal.finished && channel.verificationPostId &&
              <div className="studio-actions"><button type="button" className="studio-button" aria-haspopup="dialog"
                disabled={busy} onClick={() => openVerification(channel)}>{labels.verify}</button></div>}
          </div>
        </li>)}</ul>
      </div>}
      {deletion && removal.finished && removal.manualChannels.length > 0 && <ul>
        {removal.manualChannels.map(channel => <li key={channel}>{channel}: {labels.manual_network_removal}</li>)}
      </ul>}
      {failed && <p role="alert">{labels.failed}</p>}
      {feedback && <p role="status">{feedback}</p>}
      {deletion && removal.receiptsUnavailable && <p role="status">{labels.receiptsUnavailable}</p>}
      <div className="studio-actions">
        {!deletion && <button type="button" className="studio-button studio-button--primary"
          aria-describedby="article-restore-info" disabled={busy || !canRestore} onClick={() => void act('restore')}>{labels.restore}</button>}
        {!removal.finished && !removal.receiptsUnavailable && <>
          <button type="button" className="studio-button" disabled={busy} onClick={() => router.refresh()}>{labels.refresh}</button>
          <button type="button" className="studio-button" disabled={busy} onClick={() => void act('retry')}>{labels.retry}</button>
        </>}
        {!deletion && !removal.receiptsUnavailable && <button type="button" className="studio-button studio-button--danger"
          aria-haspopup="dialog" disabled={busy} onClick={() => dialog.current?.showModal()}>{labels.remove}</button>}
      </div>
    </section>
    {!deletion && <dialog className="studio-dialog" ref={dialog} aria-labelledby="archive-delete-heading"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="studio-dialog-content">
        <h2 id="archive-delete-heading">{labels.confirm}</h2>
        {removal.title && <p lang={removal.locale ?? undefined}><strong>{removal.title}</strong></p>}
        <p>{labels.confirmBody}</p>
        <p>{labels.manual}</p>
        {failed && <p role="alert">{labels.failed}</p>}
        <div className="studio-actions">
          <button type="button" className="studio-button" disabled={busy} onClick={() => dialog.current?.close()}>{labels.cancel}</button>
          <button type="button" className="studio-button studio-button--danger" disabled={busy}
            onClick={() => void act('delete')}>{busy ? labels.waiting : labels.remove}</button>
        </div>
      </div>
    </dialog>}
    {deletion && !removal.finished && <dialog className="studio-dialog" ref={verifyDialog}
      aria-labelledby="buffer-confirm-heading" aria-describedby="buffer-confirm-help"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="studio-dialog-content">
        <h2 id="buffer-confirm-heading">{labels.verifyTitle}</h2>
        {selected && <div>
          <p><strong>{selected.name}</strong> · {publicationInfo(selected)}</p>
          <p>{labels.receipt}: <code>{selected.verificationPostId}</code></p>
        </div>}
        <p id="buffer-confirm-help">{labels.verifyBody}</p>
        <p>{labels.manual}</p>
        {verifyError && <p role="alert">{verifyError}</p>}
        <div className="studio-actions">
          <button type="button" className="studio-button" ref={verifyCancel} disabled={busy}
            onClick={() => verifyDialog.current?.close()}>{labels.cancel}</button>
          <button type="button" className="studio-button studio-button--primary" disabled={busy || !selected}
            onClick={() => void attestAbsence()}>{busy ? labels.waiting : labels.attest}</button>
        </div>
      </div>
    </dialog>}
  </main>;
}
