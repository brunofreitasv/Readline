'use client';

import { useId, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { saveBufferPreviewAction } from './actions';
import { copyFieldNames, copyFieldsFromPreview, copyWordCount, MAX_HOOK_WORDS, validateCopy, type CopyFields } from './copy-validation';
import { distributionCopy, distributionValidationCopy, type DistributionCopyKey } from './studio-copy';
import type { DistributionDestination, DistributionEvent } from './types';

const fieldLabels = {
  hook: 'Abertura',
  summary: 'Resumo',
  takeaway: 'Fechamento (opcional)',
} as const satisfies Record<keyof CopyFields, DistributionCopyKey>;

export function BufferPreviewEditor({ destination, event, canEdit, canApprove, approvalPending, disabled, onApprove, onSaved, onEditingChange }: {
  destination: DistributionDestination;
  event: DistributionEvent;
  canEdit: boolean;
  canApprove: boolean;
  approvalPending: boolean;
  disabled: boolean;
  onApprove: () => void;
  onEditingChange?: (editing: boolean) => void;
  onSaved?: () => Promise<void>;
}) {
  const locale = useInterfaceLocale();
  const t = distributionCopy(locale);
  const validationMessageId = useId();
  const [draft, setDraft] = useState<{ fields: CopyFields; original: CopyFields; version: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const { canonicalUrl, locale: contentLocale } = event;
  const showEditor = draft && canonicalUrl && contentLocale;

  function startEditing() {
    if (!contentLocale) return;
    const fields = destination.previewFields ?? copyFieldsFromPreview(destination.previewText, destination.service, contentLocale)
      ?? { hook: '', summary: '' };
    setDraft({ fields, original: fields, version: destination.previewVersion });
    setDiscarding(false);
    setCopied(null);
    onEditingChange?.(true);
    setSaveFailed(false);
  }

  if (showEditor) {
    const checked = validateCopy(draft.fields, destination.service, canonicalUrl, contentLocale);
    const dirty = copyFieldNames.some(field => draft.fields[field] !== draft.original[field]);
    const stale = !canEdit || draft.version !== destination.previewVersion || (savedVersion !== null && draft.version < savedVersion);
    const reason = Object.values(draft.fields).some(Boolean) ? checked.reason : null;

    function dismiss() {
      setDraft(null);
      setDiscarding(false);
      onEditingChange?.(false);
    }

    async function copyEdits() {
      if (!draft) return;
      try { await navigator.clipboard.writeText(copyFieldNames.map(field => draft.fields[field] ?? '').filter(Boolean).join('\n\n')); setCopied(true); }
      catch { setCopied(false); }
    }

    async function save() {
      if (!draft || stale || checked.reason || disabled || saving) return;
      setSaving(true);
      setSaveFailed(false);
      try {
        const result = await saveBufferPreviewAction({ eventId: destination.eventId, channelId: destination.channelId,
          expectedVersion: draft.version, fields: draft.fields });
        setSavedVersion(result.version);
        dismiss();
        await onSaved?.();
      } catch {
        setSaveFailed(true);
        await onSaved?.();
      } finally {
        setSaving(false);
      }
    }

    return <div className="studio-flow">
      {copyFieldNames.map(field => {
        const fieldId = validationMessageId + '-' + field;
        const invalid = Boolean(reason && checked.field === field);
        return <div className="studio-field" key={field}>
          <label htmlFor={fieldId}>{t(fieldLabels[field])}</label>
          <textarea id={fieldId} className="studio-control" lang={contentLocale} rows={field === 'summary' ? 3 : 1}
            value={draft.fields[field] ?? ''}
            aria-invalid={invalid}
            aria-describedby={[field === 'hook' && fieldId + '-count', invalid && fieldId + '-error'].filter(Boolean).join(' ') || undefined}
            readOnly={saving || stale} onChange={input => setDraft({
              ...draft, fields: { ...draft.fields, [field]: input.currentTarget.value },
            })} />
          {field === 'hook' && <p id={fieldId + '-count'} className="studio-meta">
            {copyWordCount(draft.fields.hook)} / {MAX_HOOK_WORDS} {t('palavras na abertura')}
          </p>}
          {invalid && reason && <p id={fieldId + '-error'} className="studio-feedback" role="status">
            {distributionValidationCopy(reason, locale, field)}
          </p>}
        </div>;
      })}
      <p className="studio-meta">{t('Link canônico')}</p>
      <p className="studio-check">{canonicalUrl}</p>
      {checked.local && <p className="studio-meta">{t('Este link só funciona no ambiente local.')}</p>}
      <p className="studio-meta">{t('Texto final')} · <output>{checked.units} / {checked.limit}</output></p>
      <p className="studio-plain-preview" lang={contentLocale}>{checked.text}</p>
      {reason && !checked.field && <p id={validationMessageId} className="studio-feedback" role="status">
        {distributionValidationCopy(reason, locale, checked.field)}
      </p>}
      {(stale || saveFailed) && <p className="studio-feedback" role="status">
        {t(stale ? 'A prévia foi alterada. Copie seu texto antes de fechar e reabra a prévia atual para editar.'
          : 'Não foi possível salvar a prévia. Confira o estado atual.')}
      </p>}
      <div className="studio-actions">
        <button type="button" className="studio-button" disabled={disabled || saving || stale || Boolean(checked.reason)}
          onClick={() => void save()}>{t(saving ? 'Salvando prévia…' : 'Salvar prévia')}</button>
        <button type="button" className="studio-button" disabled={saving}
          onClick={() => dirty ? setDiscarding(true) : dismiss()}>{t('Cancelar edição')}</button>
        {stale && <button type="button" className="studio-button" onClick={() => void copyEdits()}>{t('Copiar minha edição')}</button>}
      </div>
      {discarding && <div className="studio-inset studio-stack">
        <p role="status">{t('Descartar as alterações que ainda não foram salvas?')}</p>
        <div className="studio-actions">
          <button className="studio-button" type="button" onClick={() => setDiscarding(false)}>{t('Continuar editando')}</button>
          <button className="studio-button studio-button--danger" type="button" onClick={dismiss}>{t('Descartar alterações')}</button>
        </div>
      </div>}
      {copied !== null && <p role="status">{t(copied ? 'Edição copiada.' : 'Não foi possível copiar. Selecione o texto nos campos.')}</p>}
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
