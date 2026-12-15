import type { SettingsRecovery } from './draft-schema';

export function SettingsHistory({ recovery }: { recovery: SettingsRecovery }) {
  const entries = [
    { title: 'Textos publicados antes da versão única', value: recovery.legacyPublished },
    { title: 'Registro legado de configurações', value: recovery.legacyDraft },
    { title: 'Versões anteriores', value: recovery.history.length ? recovery.history : null },
  ].filter(({ value }) => value !== null);
  if (!entries.length) return null;
  return <details className="studio-panel">
    <summary>Histórico somente para consulta</summary>
    <p className="studio-meta">Você pode copiar estes textos. O histórico não altera o que está publicado.</p>
    {entries.map(({ title, value }) => <div key={title}>
      <h3>{title}</h3>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(value, null, 2)}</pre>
    </div>)}
  </details>;
}
