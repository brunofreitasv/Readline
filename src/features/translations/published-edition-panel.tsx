'use client';

import { useEffect, useState } from 'react';
import { unpublishAction } from '@/features/publishing/actions';
import { jobStatusLabels } from '@/features/jobs/types';
import { changePublishedTranslationAction, readPublishedTranslationAction, requestPublishedTranslationAction } from './actions';
import type { PublishedTranslationState } from './service';

const messages: Record<string,string> = {
  AI_DISABLED: 'Configure o Gemini e o orçamento para gerar uma tradução.',
  BUDGET_EXCEEDED: 'O orçamento de IA não cobre esta tentativa.',
  STALE_SOURCE: 'O original publicado mudou. Atualize a página e confira antes de gerar.',
  STALE_JOB: 'Esta tentativa já mudou. Confira o status atual antes de cancelar.',
  PUBLICATION_SOURCE_CONFLICT: 'O idioma do original publicado não coincide com o original atual do estúdio.',
  STALE_TARGET: 'A edição mudou. Confira a versão atual antes de tentar novamente.',
  REPLACE_MANUAL_REQUIRED: 'Confirme a substituição da edição anterior.',
  RETRY_NOT_AVAILABLE: 'Não há outra tentativa disponível para esta publicação.',
  SLUG_CONFLICT: 'O endereço desta edição já está em uso. Nenhuma edição foi substituída.',
  PREVIOUS_USAGE_UNKNOWN: 'Ainda não foi possível confirmar o custo de uma tentativa para este conteúdo. Não será gerada outra tradução.',
  AI_TRANSLATION_FAILED: 'O Gemini não retornou uma tradução válida. Nenhuma edição foi substituída.',
};

export function PublishedEditionPanel({ articleId, state, onChange }: {
  articleId: string; state: PublishedTranslationState; onChange: () => void;
}) {
  const [current, setCurrent] = useState(state);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { source, edition, job, locale, enabled } = current;
  const pending = job?.status === 'queued' || job?.status === 'running';
  const language = locale === 'pt' ? 'português' : 'inglês';

  useEffect(() => {
    if (!pending) return;
    let active = true;
    const interval = window.setInterval(() => {
      void readPublishedTranslationAction(articleId).then((next) => {
        if (!active) return;
        setCurrent(next);
        if (next.job?.status === 'succeeded') onChange();
      }).catch(() => { if (active) setMessage('Não foi possível atualizar o status.'); });
    }, 5000);
    return () => { active = false; window.clearInterval(interval); };
  }, [articleId, pending, onChange]);

  async function perform(action: () => Promise<{ ok: true } | { ok: false; code: string }>) {
    setBusy(true);
    setMessage('');
    try {
      const result = await action();
      if (!result.ok) setMessage(messages[result.code] ?? 'Não foi possível concluir a ação.');
      else setMessage('');
      const next = await readPublishedTranslationAction(articleId);
      setCurrent(next);
      if (result.ok && !next.job?.retryable && next.job?.status !== 'queued' && next.job?.status !== 'running') onChange();
    } catch { setMessage('Não foi possível atualizar a edição.'); }
    finally { setBusy(false); }
  }

  if (current.sourceConflict) {
    return <section className="studio-panel studio-flow" aria-labelledby="published-edition-heading">
      <h2 id="published-edition-heading">Idioma do original publicado</h2>
      <p role="status">{source
        ? 'Há originais publicados nos dois idiomas. Para voltar a gerar uma tradução, retire todas as versões do blog e publique novamente só o original atual.'
        : 'O idioma do original mudou no estúdio. Publique o original no idioma atual para concluir a mudança, ou retire todas as versões do blog para recomeçar. Nenhuma edição pode ser retirada separadamente.'}</p>
      {message && <p className="studio-feedback" role="status">{message}</p>}
      <div className="studio-actions">
        <button type="button" className="studio-button studio-button--danger" disabled={busy} onClick={() => {
          if (window.confirm('Retirar o original e todas as versões deste artigo do blog? Posts externos permanecem publicados. Uma tradução pendente será cancelada, mas pode já ter gerado custo.')) {
            void perform(() => unpublishAction({ articleId, locale:locale === 'pt' ? 'en' : 'pt' }));
          }
        }}>Retirar todas as versões do blog</button>
      </div>
    </section>;
  }
  if (!source && !edition?.slug) return null;
  const manual = edition?.kind === 'legacy';
  const retryJobId = job?.retryable ? job.id : null;
  const canRequest = !job || retryJobId || (!edition?.slug && job.status === 'succeeded');

  function generate() {
    if (!source) return;
    if (manual && !window.confirm('Substituir a edição anterior pela tradução de IA? A versão publicada anteriormente será arquivada.')) return;
    void perform(() => requestPublishedTranslationAction({ articleId, source, targetRevisionId: edition?.revisionId ?? null,
      targetWithdrawnAt: edition?.withdrawnAt ?? null,
      replaceManual: manual, retryJobId }));
  }

  return <section className="studio-panel studio-flow" aria-labelledby="published-edition-heading">
    <h2 id="published-edition-heading">Versão em {language}</h2>
    <p className="studio-meta" role="status">{edition?.slug
      ? edition.current ? 'Publicada' : 'Publicada · desatualizada'
      : edition ? 'Retirada do blog' : 'Nenhuma versão publicada'}
      {edition?.slug && edition.kind === 'ai_translation' && ' · traduzida por IA'}</p>
    {source && !enabled && <p className="studio-meta">{messages.AI_DISABLED} O original continua publicado.</p>}
    {source && enabled && !edition?.current && <p className="studio-meta">Gera e publica uma tradução por IA a partir do original que está no blog, não do rascunho.</p>}
    {job && job.status !== 'succeeded' && <p className="studio-feedback" role="status">{jobStatusLabels[job.status]}
      {job.errorCode && job.errorCode !== 'TRANSLATION_USAGE_UNKNOWN' && messages[job.errorCode] ? ` · ${messages[job.errorCode]}` : ''}
      {!pending && job.usageUnresolved && ' · O Gemini pode já ter gerado custo. O uso ainda não foi confirmado, então uma nova tentativa está bloqueada.'}
      {!pending && retryJobId && ' · Uma nova tentativa pode usar o orçamento de IA.'}</p>}
    {message && <p className="studio-feedback" role="status">{message}</p>}
    <div className="studio-actions">
      {source && !edition?.current && !pending && canRequest && <button type="button" className="studio-button" disabled={busy || !enabled}
        onClick={generate}>{retryJobId ? 'Tentar novamente' : edition?.slug ? `Atualizar versão em ${language}` : `Gerar versão em ${language}`}</button>}
      {pending && job && <button type="button" className="studio-button" disabled={busy}
        onClick={() => {
          if (window.confirm('Cancelar a tradução impede a publicação, mas o Gemini pode já ter gerado custo. Cancelar agora?')) {
            void perform(() => changePublishedTranslationAction(articleId, { operation:'cancel', jobId:job.id }));
          }
        }}>Cancelar tradução</button>}
      {edition?.slug && <>
        <a className="studio-button" href={`/${locale}/${locale === 'pt' ? 'artigos' : 'articles'}/${encodeURIComponent(edition.slug)}`}>Ver versão em {language}</a>
        <button type="button" className="studio-button studio-button--danger" disabled={busy} onClick={() => {
          const pendingCost = pending ? ' A tradução pendente será cancelada, mas o Gemini pode já ter gerado custo.' : '';
          if (window.confirm(`Retirar apenas a versão em ${language}? O original e as publicações externas não serão retirados.${pendingCost}`)) {
            void perform(() => changePublishedTranslationAction(articleId, { operation:'withdraw', publicationId:edition.id,
              revisionId:edition.revisionId, publishedAt:edition.publishedAt }));
          }
        }}>Retirar versão em {language}</button>
      </>}
    </div>
  </section>;
}
