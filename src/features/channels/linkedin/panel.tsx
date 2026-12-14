import Link from 'next/link';
import type { Owner } from '@/features/auth/owner';
import type { ChannelVersion } from '../types';
import { disconnectLinkedInAction } from './actions';
import { getLinkedInConnection } from './connection';
import { LinkedInApproveButton, LinkedInConfirmationForm } from './controls';
import { readLinkedInOAuthConfig } from './oauth';
import { getLinkedInPublication, getUnresolvedLinkedInPublications, isLinkedInPublishingConfigured, LINKEDIN_TEXT_LIMIT, linkedInPreview } from './publish';

const connectionNotices: Record<string, string> = {
  connected: 'Conta conectada ao LinkedIn.',
  cancelled: 'Conexão com o LinkedIn cancelada.',
  error: 'Não foi possível conectar a conta. Inicie a conexão novamente.',
  not_configured: 'A conexão do LinkedIn ainda precisa ser configurada.',
};

export async function LinkedInConnectionPanel({ owner, notice }: { owner: Owner; notice?: string | string[] }) {
  const configured = Boolean(readLinkedInOAuthConfig());
  const [connection, unresolved] = await Promise.all([getLinkedInConnection(owner), getUnresolvedLinkedInPublications(owner)]);
  const message = typeof notice === 'string' && Object.hasOwn(connectionNotices, notice) ? connectionNotices[notice] : null;
  return (
    <section className="studio-connection" aria-labelledby="linkedin-connection-title">
      <h2 id="linkedin-connection-title">LinkedIn</h2>
      {message && <p role="status">{message}</p>}
      {connection.status === 'connected' && <p>Perfil conectado <code>{connection.memberUrn}</code></p>}
      {connection.status === 'expired' && <p>A autorização expirou. Reconecte seu perfil para publicar.</p>}
      {configured && connection.status === 'disconnected' && <p>Perfil não conectado.</p>}
      {!configured && notice !== 'not_configured' && <p>A conexão do LinkedIn ainda precisa ser configurada.</p>}
      {(configured || connection.status !== 'disconnected') && <div className="studio-connection-actions">
        {configured && <form action="/api/linkedin/connect" method="post">
          <button className="studio-button" type="submit">{connection.status === 'disconnected' ? 'Conectar LinkedIn' : 'Reconectar LinkedIn'}</button>
        </form>}
        {connection.status !== 'disconnected' && <form action={disconnectLinkedInAction}>
          <button className="studio-button studio-button--danger" type="submit">Desconectar LinkedIn</button>
        </form>}
      </div>}
      {unresolved.length > 0 && (
        <div className="studio-connection-pending">
          <h3>Envios a confirmar</h3>
          <p>Confira o perfil indicado e informe o link de cada publicação que encontrar.</p>
          <ul role="list">{unresolved.map((item) => <li key={item.job_id}>
            <p><a href={item.blog_url}>{item.blog_url}</a> · <code>{item.member_urn}</code></p>
            <LinkedInConfirmationForm jobId={item.job_id} />
          </li>)}</ul>
        </div>
      )}
    </section>
  );
}

export async function LinkedInPublicationPanel({ owner, version }: { owner: Owner; version: ChannelVersion }) {
  const connection = await getLinkedInConnection(owner);
  const publication = await getLinkedInPublication(owner, version, connection.memberUrn);
  const preview = linkedInPreview(version);
  const configured = isLinkedInPublishingConfigured();
  const status = publication.current?.jobs.status;
  const error = publication.current?.jobs.error_code;
  const canApprove = !publication.unresolved && (!status || status === 'failed' || status === 'cancelled');
  return (
    <section className="studio-stack studio-panel-divider" aria-labelledby="linkedin-publication-title">
      <h4 id="linkedin-publication-title">Publicação no LinkedIn</h4>
      <p className="studio-meta">Visibilidade pública · {version.locale.toUpperCase()}{connection.memberUrn ? ` · ${connection.memberUrn}` : ''}</p>
      <pre className="studio-inset studio-plain-preview" lang={version.locale}>{preview}</pre>
      {publication.current?.external_id && <p className="studio-feedback" role="status">Publicado no LinkedIn. <code>{publication.current.external_id}</code></p>}
      {publication.current?.manual_post_url && <p className="studio-feedback" role="status">Publicação confirmada por você. <a href={publication.current.manual_post_url}>Ver publicação</a></p>}
      {publication.unresolved && (
        <>
          <p className="studio-feedback" role="status">O LinkedIn pode ter recebido o envio. Confira seu perfil e informe o link se a publicação estiver lá.</p>
          <LinkedInConfirmationForm jobId={publication.unresolved.job_id} />
        </>
      )}
      {(status === 'queued' || status === 'running') && <p className="studio-feedback" role="status">Envio aprovado. Atualize a página para ver o resultado.</p>}
      {status === 'failed' && <p className="studio-feedback" role="status">{error === 'LINKEDIN_RECONNECT_REQUIRED'
        ? 'Reconecte o LinkedIn no estúdio antes de aprovar de novo.' : 'O envio falhou.'}</p>}
      {canApprove && (!configured ? <p className="studio-feedback" role="status">A publicação automática está indisponível. O resumo está disponível para exportação.</p>
        : connection.status !== 'connected' || !connection.memberUrn ? <p className="studio-feedback"><Link href="/studio">Conecte seu perfil no estúdio</Link> para publicar.</p>
          : preview.length > LINKEDIN_TEXT_LIMIT ? <p className="studio-feedback" role="status">O resumo com o link deve ter até 3.000 caracteres.</p>
            : <LinkedInApproveButton versionId={version.id} hash={version.hash} memberUrn={connection.memberUrn} />)}
    </section>
  );
}
