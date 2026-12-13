'use client';

import { useEffect, useState } from 'react';
import { saveRevisionAction } from '@/features/articles/actions';
import type { Revision } from '@/features/articles/types';
import { readTranslationAction, requestTranslationAction } from './actions';
import { TranslationPanel } from './panel';

export function TranslationWorkflow({ source, editorBusy, onDirtyChange }: {
  source: Revision; editorBusy: boolean; onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<Revision | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [changed, setChanged] = useState(false);
  const [working, setWorking] = useState(false);
  const active = status === 'queued' || status === 'running';

  useEffect(() => {
    let disposed = false;
    async function poll() {
      try {
        const state = await readTranslationAction(source.articleId, source.id);
        if (disposed) return;
        if (!changed) setDraft(state.translation);
        setStatus(state.status);
        if (state.errorCode) setMessage(`Tradução interrompida (${state.errorCode}).`);
      } catch {
        if (!disposed) setMessage('Não foi possível carregar a tradução.');
      }
    }
    void poll();
    const timer = active ? window.setInterval(() => void poll(), 4000) : undefined;
    return () => { disposed = true; window.clearInterval(timer); };
  }, [active, changed, source.articleId, source.id]);

  async function generate() {
    if (working || active || changed || editorBusy) return;
    setWorking(true);
    setMessage('');
    try {
      const job = await requestTranslationAction(source.id);
      setStatus(job.status);
    } catch {
      setMessage('Não foi possível solicitar a tradução.');
    } finally {
      setWorking(false);
    }
  }

  async function save() {
    if (!draft || working || active) return;
    setWorking(true);
    try {
      const saved = await saveRevisionAction(draft, draft.id);
      setDraft(saved);
      setChanged(false);
      onDirtyChange(false);
      setMessage('Tradução salva. Abra o editor em inglês para aprovar e publicar.');
    } catch {
      setMessage('Não foi possível salvar. O texto editado continua neste painel.');
    } finally {
      setWorking(false);
    }
  }

  return <section className="studio-panel" aria-labelledby="translation-heading">
    <h2 id="translation-heading">Português → English</h2>
    <TranslationPanel source={source} translation={draft} currentPtId={source.id}
      generating={active} disabled={working || changed || editorBusy}
      editingDisabled={working || active || editorBusy}
      onGenerate={generate}
      onEdit={(revision, field, value) => {
        if (working || active || editorBusy) return;
        setDraft({ ...revision, [field]: value });
        setChanged(true);
        onDirtyChange(true);
      }} />
    {changed && <div className="studio-actions studio-panel-divider">
      <button className="studio-button studio-button--primary" type="button" disabled={working || active} onClick={() => void save()}>Salvar versão em inglês</button>
      <button className="studio-button studio-button--danger" type="button" disabled={working || active} onClick={() => {
        if (!window.confirm('Descartar as alterações da tradução?')) return;
        setChanged(false);
        onDirtyChange(false);
      }}>Descartar alterações</button>
    </div>}
    {message && <p className="studio-feedback" role="status">{message}</p>}
  </section>;
}
