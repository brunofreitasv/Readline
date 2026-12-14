'use client';

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { approveLinkedInAction, confirmLinkedInAction } from './actions';

const approvalMessages: Record<string, string> = {
  STALE: 'A versão mudou. Recarregue a página e revise o resumo atual.',
  NOT_CONFIGURED: 'A publicação automática no LinkedIn está indisponível.',
  LINKEDIN_RECONNECT_REQUIRED: 'Reconecte a conta do LinkedIn no estúdio.',
  LINKEDIN_DESTINATION_CHANGED: 'O perfil conectado mudou. Recarregue a página e confira o destino.',
  LINKEDIN_ALREADY_QUEUED: 'Há uma publicação do LinkedIn em andamento para este artigo.',
  LINKEDIN_ALREADY_PUBLISHED: 'Este texto já foi publicado neste perfil.',
  LINKEDIN_CONFIRMATION_REQUIRED: 'Confirme a publicação anterior antes de enviar outra versão.',
  LINKEDIN_TEXT_TOO_LONG: 'O resumo com o link deve ter até 3.000 caracteres.',
  INVALID_PUBLIC_URL: 'O link não corresponde à versão pública do artigo.',
  PUBLIC_SOURCE_REQUIRED: 'Publique esta versão no blog antes de enviá-la ao LinkedIn.',
};

export function LinkedInApproveButton({ versionId, hash, memberUrn }: { versionId: string; hash: string; memberUrn: string }) {
  const router = useRouter();
  const [message, action, pending] = useActionState(async () => {
    const error = await approveLinkedInAction(versionId, hash, memberUrn);
    router.refresh();
    return error ? approvalMessages[error] ?? 'Não foi possível aprovar o envio.' : 'Aprovação registrada.';
  }, '');
  return (
    <form className="studio-stack" action={action}>
      <button className="studio-button studio-button--primary" type="submit" disabled={pending}>Aprovar e publicar no LinkedIn</button>
      {message && <p className="studio-feedback" role="status">{message}</p>}
    </form>
  );
}

export function LinkedInConfirmationForm({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [message, action, pending] = useActionState(async (_previous: string, form: FormData) => {
    const error = await confirmLinkedInAction(jobId, form);
    if (!error) router.refresh();
    return error === 'INVALID_LINKEDIN_URL' ? 'Informe o link HTTPS da publicação no LinkedIn.' :
      error ? 'Não foi possível registrar a confirmação.' : 'Publicação confirmada por você.';
  }, '');
  return (
    <form className="studio-stack" action={action}>
      <label className="studio-field">URL da publicação no LinkedIn <input className="studio-control" type="url" name="url" required maxLength={2000} /></label>
      <button className="studio-button" type="submit" disabled={pending}>Confirmar publicação manualmente</button>
      {message && <p className="studio-feedback" role="status">{message}</p>}
    </form>
  );
}
