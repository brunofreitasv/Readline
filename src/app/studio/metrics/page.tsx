import { readAiConfig } from '@/features/ai/budget';
import { requireOwner } from '@/features/auth/owner';
import { getStudioMetrics } from '@/features/settings/metrics';
import './metrics.css';

const taskNames: Record<string, string> = {
  review: 'Revisão com fontes', translation: 'Tradução', content_translation: 'Tradução de currículo e perfil',
  adaptation_linkedin: 'Adaptação para LinkedIn', adaptation_substack: 'Adaptação para Substack',
  linkedin_publish: 'Publicação no LinkedIn', other: 'Outras tarefas',
};
const statuses: Record<string, string> = {
  queued: 'Na fila', running: 'Em execução', succeeded: 'Concluída',
  failed: 'Falhou', cancelled: 'Cancelada', uncertain: 'Resultado incerto',
};
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });

function cost(microusd: number) {
  return currency.format(microusd / 1_000_000);
}

export default async function MetricsPage() {
  await requireOwner();
  const metrics = await getStudioMetrics();
  const limit = Number(readAiConfig()?.monthly ?? 0);
  const total = metrics.costs.settled + metrics.costs.reserved + metrics.costs.uncertain;
  const percent = limit ? Math.round(100 * total / limit) : 0;
  const month = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${metrics.month}-01T00:00:00Z`));
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <div className="studio-stack">
      <h1>Métricas do estúdio</h1>
      <p className="studio-meta metrics-period">Consumo de {month} · UTC</p>
    </div>

    <section className="studio-panel" aria-labelledby="metrics-cost">
      <h2 id="metrics-cost">Consumo de IA</h2>
      <dl className="metrics-grid">
        <div><dt>Apurado</dt><dd>{cost(metrics.costs.settled)}</dd></div>
        <div><dt>Reservado</dt><dd>{cost(metrics.costs.reserved)}</dd></div>
        <div><dt>Estimativa em aberto</dt><dd>{cost(metrics.costs.uncertain)}</dd></div>
      </dl>
      {limit > 0 && <div className="studio-inset metrics-budget">
        <label htmlFor="budget-progress">Orçamento usado ou reservado · {percent}%</label>
        <progress id="budget-progress" max={limit} value={Math.min(total, limit)} />
        <p className="studio-meta">{cost(total)} de {cost(limit)}</p>
      </div>}
      <p className="metrics-muted">Valores estimados em dólares a partir das tarifas do app. Confira a cobrança no provedor.</p>
      {metrics.costs.meteredResponses > 0 && <dl className="metrics-grid">
        <div><dt>Tokens de entrada registrados</dt><dd>{metrics.costs.inputTokens.toLocaleString('pt-BR')}</dd></div>
        <div><dt>Tokens de saída registrados</dt><dd>{metrics.costs.outputTokens.toLocaleString('pt-BR')}</dd></div>
        <div><dt>Buscas registradas</dt><dd>{metrics.costs.searchRequests.toLocaleString('pt-BR')}</dd></div>
      </dl>}
      {metrics.costByKind.length > 0 && <dl className="metrics-breakdown">
        {metrics.costByKind.map(({ kind, microusd }) => <div key={kind}><dt>{taskNames[kind] ?? kind}</dt><dd>{cost(microusd)}</dd></div>)}
      </dl>}
    </section>

    <section className="studio-panel" aria-labelledby="metrics-editorial">
      <h2 id="metrics-editorial">Editorial</h2>
      <dl className="metrics-grid">
        <div><dt>Artigos no estúdio</dt><dd>{metrics.editorial.articles}</dd></div>
        <div><dt>Versões com alterações não publicadas</dt><dd>{metrics.editorial.drafts}</dd></div>
        <div><dt>Publicados em PT</dt><dd>{metrics.editorial.publishedPt}</dd></div>
        <div><dt>Publicados em EN</dt><dd>{metrics.editorial.publishedEn}</dd></div>
      </dl>
    </section>

    <section className="studio-panel" aria-labelledby="metrics-jobs">
      <h2 id="metrics-jobs">Atividade do sistema</h2>
      <dl className="metrics-grid">
        <div><dt>Na fila</dt><dd>{metrics.jobs.queued}</dd></div>
        <div><dt>Em execução</dt><dd>{metrics.jobs.running}</dd></div>
        <div><dt>Concluídas neste mês</dt><dd>{metrics.jobs.succeeded}</dd></div>
        <div><dt>Falhas neste mês</dt><dd>{metrics.jobs.failed}</dd></div>
        <div><dt>Resultados incertos</dt><dd>{metrics.jobs.uncertain}</dd></div>
      </dl>
      <h3 id="metrics-recent">Tarefas recentes</h3>
      {metrics.recent.length ? <div className="metrics-table-wrap" role="region" aria-labelledby="metrics-recent" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Tarefa</th><th scope="col">Estado</th><th scope="col">Solicitada (UTC)</th><th scope="col">Custo estimado</th></tr></thead>
          <tbody>{metrics.recent.map((entry) => <tr key={entry.id}>
            <th scope="row">{taskNames[entry.kind] ?? entry.kind}</th>
            <td><span className="metrics-status">{statuses[entry.status] ?? entry.status}</span>
              {entry.errorCode && <small className="studio-meta">{entry.errorCode}</small>}</td>
            <td><time className="studio-meta" dateTime={entry.started}>{dateTime.format(new Date(entry.started))}</time></td>
            <td className="metrics-value">{cost(entry.microusd)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="studio-feedback">As tarefas aparecem aqui conforme você usa o estúdio.</p>}
    </section>
  </main>;
}
