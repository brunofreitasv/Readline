'use client';

import { useEffect, useState } from 'react';
import { checkBufferConnectionAction, getBufferSettingsAction, saveBufferSettingsAction } from './actions';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { bufferDashboard, channelServiceLabels, distributionCopy, formatDistributionCheck, type DistributionCopyKey } from './studio-copy';
import type { BufferChannelHealth, BufferProviderHealth, BufferSettingsView } from './types';

const providerLabels: Record<BufferProviderHealth, DistributionCopyKey> = {
  unknown: 'Conexão ainda não verificada', healthy: 'Chave válida na última verificação',
  invalid_key: 'Chave inválida ou revogada', insufficient_scope: 'Permissões insuficientes',
  rate_limited: 'Limite de chamadas atingido', unavailable: 'Buffer temporariamente indisponível',
};
const channelLabels: Record<BufferChannelHealth, DistributionCopyKey> = {
  unknown: 'Não verificado', healthy: 'Conectado', disconnected: 'Desconectado',
  locked: 'Bloqueado', paused: 'Fila pausada', no_permission: 'Sem permissão para distribuir',
};
const errorMessages: Partial<Record<string, DistributionCopyKey>> = {
  INVALID_INPUT: 'Confira a data e os canais selecionados.',
  STALE_SETTINGS: 'As configurações mudaram. Confira o estado atual e tente novamente.',
  INVALID_SELECTION: 'Selecione uma organização ou canal verificado no Buffer.',
  NO_ORGANIZATIONS: 'A chave não deu acesso a nenhuma organização no Buffer.',
  MISSING_KEY: 'Chave não configurada no servidor.',
  UNAUTHORIZED: 'Sua sessão não pôde ser confirmada. Entre no Studio novamente.',
};

function expiryMessage(keyExpiry: string, now: number, t: ReturnType<typeof distributionCopy>): string | null {
  if (!keyExpiry) return null;
  const days = (Date.parse(keyExpiry) - Date.parse(new Date(now).toISOString().slice(0, 10))) / 86_400_000;
  return days < 0 ? t("A data de validade informada já passou.")
    : days <= 7 ? t("A data de validade informada vence em até sete dias.") : null;
}

export function BufferSettingsPanel({ initial }: { initial: BufferSettingsView }) {
  const locale = useInterfaceLocale();
  const t = distributionCopy(locale);
  const [current, setCurrent] = useState(initial);
  const [now, setNow] = useState(initial.observedAt);
  useEffect(() => {
    const start = performance.now();
    const interval = window.setInterval(() => {
      setNow(current.observedAt + performance.now() - start);
    }, 60_000);
    return () => window.clearInterval(interval);
  }, [current.observedAt]);
  const [enabled, setEnabled] = useState(initial.settings?.enabled ?? false);
  const [channelIds, setChannelIds] = useState(initial.settings?.channels.filter(item => item.selected).map(item => item.channelId) ?? []);
  const [keyExpiry, setKeyExpiry] = useState(initial.settings?.keyExpiry ?? '');
  const [chooser, setChooser] = useState<{
    organizations: Array<{ id: string; name: string }>; accountId: string; generation: number;
  } | null>(null);
  const [organizationId, setOrganizationId] = useState('');
  const organizations = chooser?.organizations ?? [];
  const [operation, setOperation] = useState<'check' | 'save' | null>(null);
  const [message, setMessage] = useState<DistributionCopyKey | ''>('');
  const { settings, configured, runtimeMode } = current;
  const modeMismatch = configured && settings !== null && settings.mode !== runtimeMode;
  const checkedMs = settings?.checkedAt ? Date.parse(settings.checkedAt) : NaN;
  const clock = Math.max(current.observedAt, now);
  const age = clock - checkedMs;
  const stale = !Number.isFinite(age) || age < -5_000 || age > 26 * 60 * 60 * 1000;
  const selected = settings?.channels.filter(channel => channel.selected) ?? [];
  const active = configured && settings?.enabled && !modeMismatch && !stale && settings.providerHealth === 'healthy' &&
    selected.length > 0 && selected.every(channel => channel.health === 'healthy' && channel.canPublish);
  const notice = expiryMessage(keyExpiry, clock, t);
  const canSave = settings && (settings.channels.length > 0 || settings.enabled);

  function clearChooser() {
    setChooser(null);
    setOrganizationId('');
  }

  function reset(next: BufferSettingsView) {
    setCurrent(next);
    setEnabled(next.settings?.enabled ?? false);
    setChannelIds(next.settings?.channels.filter(channel => channel.selected).map(channel => channel.channelId) ?? []);
    setKeyExpiry(next.settings?.keyExpiry ?? '');
  }

  async function check() {
    setOperation('check');
    setMessage('');
    try {
      const result = configured
        ? await checkBufferConnectionAction(chooser && organizationId ? {
          organizationId, expectedAccountId: chooser.accountId, expectedGeneration: chooser.generation,
        } : {})
        : await getBufferSettingsAction();
      if (!result.ok) {
        if (result.code === 'STALE_SETTINGS' || result.code === 'INVALID_SELECTION' || result.code === 'NO_ORGANIZATIONS') {
          clearChooser();
          const latest = await getBufferSettingsAction();
          if (latest.ok) reset(latest.view);
        }
        setMessage(errorMessages[result.code] ?? "Não foi possível verificar a conexão.");
        return;
      }
      if ('accountId' in result && typeof result.accountId === 'string' && 'organizations' in result && Array.isArray(result.organizations)) {
        if (!result.view.settings) {
          clearChooser();
          setMessage("Não foi possível verificar as configurações. Atualize a conexão antes de escolher uma organização.");
          return;
        }
        if (result.view.settings.generation !== settings?.generation) reset(result.view);
        setChooser({ organizations: result.organizations, accountId: result.accountId, generation: result.view.settings.generation });
        setOrganizationId('');
        return;
      }
      clearChooser();
      if (result.view.settings?.generation === settings?.generation) setCurrent(result.view);
      else reset(result.view);
      setMessage("Estado da conexão atualizado.");
    } catch {
      setMessage("Não foi possível verificar a conexão.");
    } finally { setOperation(null); }
  }

  async function save() {
    if (!settings) return;
    setOperation('save');
    setMessage('');
    try {
      const result = await saveBufferSettingsAction({ expectedGeneration: settings.generation, enabled, channelIds, keyExpiry: keyExpiry || null });
      if (result.ok) {
        reset(result.view);
        setMessage("Configurações salvas.");
        return;
      }
      if (result.code === 'STALE_SETTINGS') {
        const latest = await getBufferSettingsAction();
        if (latest.ok) reset(latest.view);
      }
      setMessage(errorMessages[result.code] ?? "Não foi possível salvar as configurações.");
    } catch {
      setMessage("Não foi possível salvar as configurações.");
    } finally { setOperation(null); }
  }

  return <section className="studio-panel studio-distribution" aria-labelledby="buffer-settings-title">
    <h2 id="buffer-settings-title">{t("Distribuição com Buffer")}</h2>
    <p>{t("A publicação no blog não depende do Buffer. Ativar a integração não envia artigos já publicados.")}</p>
    <div className="studio-inset">
      <p><strong>{!configured ? t("Chave não configurada") : !settings ? t("Configuração indisponível")
        : !settings.enabled ? t("Distribuição desativada") : modeMismatch ? t("Modo alterado no servidor")
        : active ? t("Conexão ativa") : t("Distribuição ativada, mas a conexão precisa de atenção")}</strong></p>
      {!configured && <p>{t("Configure a chave no ambiente do servidor para conectar. Você pode continuar usando o blog normalmente.")}</p>}
      {configured && settings && <>
        {settings.organizationId && <p className="studio-meta">{t("Organização conectada:")} {settings.organizationId}</p>}
        <p className="studio-meta">{t(providerLabels[settings.providerHealth])} · {t("Última verificação:")} {formatDistributionCheck(settings.checkedAt, locale)}</p>
        {settings.checkedAt && stale && <p className="studio-meta">{t("A última verificação não é recente. Verifique a conexão.")}</p>}
        {modeMismatch && <p>{t("Confira a seleção e salve para aplicar o modo atual apenas a novas publicações.")}</p>}
        <p>{runtimeMode === 'live' ? t("Modo de envio: novos artigos podem ser agendados no Buffer. Atualizações precisam de aprovação.")
          : t("Modo rascunho: cria rascunhos no Buffer, sem enviar às redes.")}</p>
      </>}
      <a href={bufferDashboard} target="_blank" rel="noreferrer">{t("Abrir Buffer")}</a>
    </div>
    <form className="studio-distribution-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      {organizations.length > 0 && <label>{t("Organização no Buffer")}
        <select value={organizationId} onChange={event => setOrganizationId(event.target.value)} disabled={operation !== null}>
          <option value="">{t("Escolha uma organização")}</option>
          {organizations.map(org => <option key={org.id} value={org.id}>{org.name} ({org.id})</option>)}
        </select>
      </label>}
      {settings && <fieldset className="studio-checklist" disabled={operation !== null || organizations.length > 0}>
        <legend>{t("Preferências de distribuição")}</legend>
        <label className="studio-check"><input type="checkbox" checked={enabled} disabled={!configured && !enabled}
          onChange={event => setEnabled(event.target.checked)} />{t("Ativar para novas publicações")}</label>
        {settings.channels.length > 0 && <fieldset className="studio-checklist studio-distribution-channels">
          <legend>{t("Canais selecionados")}</legend>
          {settings.channels.map(channel => <div key={channel.channelId}>
            <label className="studio-check"><input type="checkbox" checked={channelIds.includes(channel.channelId)}
              disabled={!channelIds.includes(channel.channelId) && !channel.selected && (settings.providerHealth !== 'healthy' || !channel.canPublish)}
              onChange={event => setChannelIds(ids => event.target.checked ? [...ids, channel.channelId] : ids.filter(id => id !== channel.channelId))} />
              <span>{channelServiceLabels[channel.service]} · {channel.name}</span>
            </label>
            <span className="studio-meta">{t(channelLabels[channel.health])}
              {channel.health === 'disconnected' && <> · <a href={bufferDashboard} target="_blank" rel="noreferrer">{t("Reconecte no Buffer")}</a></>}
            </span>
          </div>)}
        </fieldset>}
        {configured && !settings.channels.length && <p>{t("Verifique a conexão para encontrar os canais disponíveis.")}</p>}
        {enabled && !channelIds.length && <p>{t("Selecione pelo menos um canal para ativar.")}</p>}
        {configured && canSave && <label>{t("Validade informada da chave (opcional)")}
          <input type="date" min="2000-01-01" max="2100-01-01" value={keyExpiry} onChange={event => setKeyExpiry(event.target.value)} />
          <span className="studio-meta">{t("Lembrete manual. O Buffer não confirma essa data.")}</span>
        </label>}
        {notice && configured && <p className="studio-feedback" role="status">{notice}</p>}
      </fieldset>}
      <div className="studio-actions">
        {(configured || !settings) && <button className={organizations.length || !settings?.channels.length ? 'studio-button studio-button--primary' : 'studio-button'}
          disabled={operation !== null || organizations.length > 0 && !organizationId} type="button" onClick={() => void check()}>
          {operation === 'check' ? t("Verificando…") : organizations.length ? t("Conectar organização") : t("Verificar conexão")}
        </button>}
        {organizations.length > 0 && <button className="studio-button" type="button" disabled={operation !== null}
          onClick={clearChooser}>{t("Cancelar")}</button>}
        {canSave && organizations.length === 0 &&
          <button className="studio-button studio-button--primary" type="submit" disabled={operation !== null || enabled && (!channelIds.length || !configured)}>
            {operation === 'save' ? t("Salvando…") : t("Salvar distribuição")}
          </button>}
      </div>
    </form>
    {message && <p className="studio-feedback" role="status">{t(message)}</p>}
  </section>;
}
