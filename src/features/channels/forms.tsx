'use client';

import { useActionState, useState } from 'react';
import type { AdaptationChannel } from '@/features/ai/contracts';
import type { Locale } from '@/features/articles/types';
import { editChannelDraftAction, recordManualPublicationAction, requestAdaptationAction } from './actions';

type Feedback = { kind: 'success' | 'error'; text: string };
const errors: Record<string, string> = {
  AI_DISABLED: 'Configure a IA para gerar rascunhos.',
  INVALID_URL: 'Informe a URL completa da publicação.',
  INVALID_PREVIOUS_VERSION: 'Outra aba salvou uma versão mais recente.',
  STALE_CHANNEL_VERSION: 'Outra aba salvou uma versão mais recente.',
  REQUIRES_PUBLIC_SOURCE: 'A versão de origem precisa estar publicada no blog.',
  INPUT_TOO_LARGE: 'O rascunho excede 100.000 caracteres.',
};

function failure(code: string, fallback: string): Feedback {
  return { kind: 'error', text: errors[code] ?? fallback };
}

function FormFeedback({ value }: { value: Feedback | null }) {
  return value && <p className="studio-feedback" role={value.kind === 'error' ? 'alert' : 'status'}>{value.text}</p>;
}

export function ChannelGenerationForm({ revisionId, channel, disabled }: {
  revisionId: string; channel: AdaptationChannel; disabled: boolean;
}) {
  const [feedback, action, pending] = useActionState<Feedback | null, FormData>(async () => {
    try {
      const result = await requestAdaptationAction(revisionId, channel);
      return result.ok ? { kind: 'success', text: 'Rascunho solicitado.' }
        : failure(result.code, 'Não foi possível colocar o rascunho na fila.');
    } catch {
      return failure('', 'Não foi possível colocar o rascunho na fila.');
    }
  }, null);
  return <form className="studio-stack" action={action}>
    <button className="studio-button studio-button--primary" type="submit" disabled={pending || disabled}>{pending ? 'Solicitando…'
      : `Gerar rascunho para ${channel === 'linkedin' ? 'LinkedIn' : 'Substack'}`}</button>
    <FormFeedback value={feedback} />
  </form>;
}

export function ChannelDraftForm({ versionId, initialBody, locale }: { versionId: string; initialBody: string; locale: Locale }) {
  const [body, setBody] = useState(initialBody);
  const [feedback, action, pending] = useActionState<Feedback | null, FormData>(async (_previous, form) => {
    const fallback = 'Não foi possível salvar. Seu texto continua neste campo.';
    try {
      const result = await editChannelDraftAction(versionId, String(form.get('body') ?? ''));
      if (result.ok) return { kind: 'success', text: 'Nova versão salva.' };
      const error = errors[result.code];
      return failure('', error ? `${error} Seu texto continua neste campo.` : fallback);
    } catch {
      return failure('', fallback);
    }
  }, null);
  return <form className="studio-stack" action={action}>
    <label className="studio-field">Editar rascunho <textarea className="studio-control studio-control--code" name="body" lang={locale} value={body} onChange={(event) => setBody(event.target.value)}
      maxLength={100000} rows={10} required readOnly={pending} /></label>
    <button className="studio-button studio-button--primary" type="submit" disabled={pending}>{pending ? 'Salvando…' : 'Salvar nova versão'}</button>
    <FormFeedback value={feedback} />
  </form>;
}

export function ManualPublicationForm({ versionId }: { versionId: string }) {
  const [url, setUrl] = useState('');
  const [feedback, action, pending] = useActionState<Feedback | null, FormData>(async (_previous, form) => {
    try {
      const result = await recordManualPublicationAction(versionId, String(form.get('url') ?? ''));
      return result.ok ? { kind: 'success', text: 'Publicação manual registrada.' }
        : failure(result.code, 'Não foi possível registrar a publicação.');
    } catch {
      return failure('', 'Não foi possível registrar a publicação.');
    }
  }, null);
  return <form className="studio-stack studio-panel-divider" action={action}>
    <label className="studio-field">URL publicada <input className="studio-control" type="url" name="url" value={url} onChange={(event) => setUrl(event.target.value)}
      required placeholder="https://..." readOnly={pending} /></label>
    <button className="studio-button" type="submit" disabled={pending}>{pending ? 'Registrando…' : 'Registrar publicação manual'}</button>
    <FormFeedback value={feedback} />
  </form>;
}
