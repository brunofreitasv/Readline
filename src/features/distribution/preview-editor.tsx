'use client';

import { useId, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { saveBufferPreviewAction } from './actions';
import { copyFieldNames, copyFieldsFromPreview, validateCopy, type CopyFields } from './copy-validation';
import { distributionCopy, distributionValidationCopy, type DistributionCopyKey } from './studio-copy';
import type { DistributionDestination, DistributionEvent } from './types';

const fieldLabels = {
  hook: 'Abertura',
  summary: 'Resumo',
  takeaway: 'Fechamento (opcional)',
} as const satisfies Record<keyof CopyFields, DistributionCopyKey>;

export function BufferPreviewEditor({ destination, event, canEdit, canApprove, approvalPending, disabled, onApprove, onSaved }: {
  destination: DistributionDestination;
  event: DistributionEvent;
  canEdit: boolean;
  canApprove: boolean;
  approvalPending: boolean;
  disabled: boolean;
  onApprove: () => void;
  onSaved?: () => Promise<void>;
}) {
  const locale = useInterfaceLocale();
  const t = distributionCopy(locale);
  const validationMessageId = useId();
  const [draft, setDraft] = useState<{ fields: CopyFields; version: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const { canonicalUrl, locale: contentLocale } = event;
  const showEditor = canEdit && draft && canonicalUrl && contentLocale;

  function startEditing() {
    if (!contentLocale) return;
    const fields = destination.previewFields ?? copyFieldsFromPreview(destination.previewText, destination.service, contentLocale)
      ?? { hook: '', summary: '' };
    setDraft({ fields, version: destination.previewVersion });
    setSaveFailed(false);
  }

  if (showEditor) {
    const checked = validateCopy(draft.fields, destination.service, canonicalUrl, contentLocale);
    const stale = draft.version !== destination.previewVersion || (savedVersion !== null && draft.version < savedVersion);
    const reason = Object.values(draft.fields).some(Boolean) ? checked.reason : null;

    async function save() {
      if (!draft || stale || checked.reason || disabled || saving) return;
      setSaving(true);
      setSaveFailed(false);
      try {
        const result = await saveBufferPreviewAction({ eventId: destination.eventId, channelId: destination.channelId,
          expectedVersion: draft.version, fields: draft.fields });
        setSavedVersion(result.version);
        setDraft(null);
        await onSaved?.();
      } catch {
        setSaveFailed(true);
        await onSaved?.();
      } finally {
        setSaving(false);
      }
    }

    return <div className="studio-flow">
      {copyFieldNames.map(field => <label className="studio-field" key={field}>
        {t(fieldLabels[field])}
        <textarea className="studio-control" lang={contentLocale} rows={field === 'summary' ? 3 : 1}
          value={draft.fields[field] ?? ''}
          aria-invalid={Boolean(reason && checked.field === field)}
          aria-describedby={reason && checked.field === field ? validationMessageId : undefined}
          readOnly={saving} onChange={input => setDraft({
            ...draft, fields: { ...draft.fields, [field]: input.currentTarget.value },
          })} />
      </label>)}
      <p className="studio-meta">{t('Link canônico')}</p>
      <p className="studio-check">{canonicalUrl}</p>
      {checked.local && <p className="studio-meta">{t('Este link só funciona no ambiente local.')}</p>}
      <p className="studio-meta">{t('Texto final')} · <output>{checked.units} / {checked.limit}</output></p>
      <p className="studio-plain-preview" lang={contentLocale}>{checked.text}</p>
      {reason && <p id={validationMessageId} className="studio-feedback" role="status">
        {distributionValidationCopy(reason, locale, checked.field)}
      </p>}
      {(stale || saveFailed) && <p className="studio-feedback" role="status">
        {t(stale ? 'A prévia mudou ou não está mais disponível. Confira o estado atual.'
          : 'Não foi possível salvar a prévia. Confira o estado atual.')}
      </p>}
      <div className="studio-actions">
        <button type="button" className="studio-button" disabled={disabled || saving || stale || Boolean(checked.reason)}
          onClick={() => void save()}>{t(saving ? 'Salvando prévia…' : 'Salvar prévia')}</button>
        <button type="button" className="studio-button" disabled={saving}
          onClick={() => setDraft(null)}>{t('Cancelar edição')}</button>
      </div>
    </div>;
  }

  const showApprove = canApprove && (savedVersion === null || destination.previewVersion >= savedVersion);
  const actions = <div className="studio-actions">
    {canEdit && <button type="button" className="studio-button" disabled={disabled || saving ||
      (savedVersion !== null && destination.previewVersion < savedVersion)}
      onClick={startEditing}>{t('Editar prévia')}</button>}
    {showApprove && <button type="button" className="studio-button studio-button--primary" disabled={disabled || saving}
      onClick={onApprove}>{t(approvalPending ? 'Aprovando…' : 'Aprovar envio ao Buffer')}</button>}
  </div>;
  const text = <p className="studio-plain-preview" lang={contentLocale ?? undefined}>{destination.previewText}</p>;
  return <>
    {showApprove && destination.previewText ? <div className="studio-distribution-preview studio-panel-divider">
      <h5>{t('Prévia exata para este canal')}</h5>
      {text}
      <p className="studio-meta">{t(destination.mode === 'draft'
        ? 'Ao aprovar, o Readline envia esta prévia como rascunho ao Buffer. Não posta na rede.'
        : 'Ao aprovar, o Readline envia esta prévia para a fila do Buffer. Isso não publica na hora.')}</p>
      {actions}
    </div> : <>
      {destination.previewText && <details className="studio-distribution-preview studio-panel-divider">
        <summary>{t('Prévia exata para este canal')}</summary>
        {text}
      </details>}
      {canEdit && actions}
    </>}
    {savedVersion !== null && destination.previewVersion === savedVersion && showApprove &&
      <p className="studio-feedback" role="status">{t('Prévia salva. Aprove esta versão para enviar ao Buffer.')}</p>}
  </>;
}
