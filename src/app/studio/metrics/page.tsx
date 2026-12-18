import { readAiConfig } from '@/features/ai/budget';
import { requireOwner } from '@/features/auth/owner';
import { getStudioMetrics } from '@/features/settings/metrics';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { operationalWindows, readOperationalMetrics } from '@/features/observability/studio-read';
import { StudioOperationalMetrics } from '@/features/observability/operational-metrics';
import './metrics.css';

const english = {
  "Revisão com fontes": "Review with sources",
  "Tradução": "Translation",
  "Tradução de currículo e perfil": "Résumé and profile translation",
  "Adaptação para LinkedIn": "LinkedIn adaptation",
  "Adaptação para Substack": "Substack adaptation",
  "Publicação no LinkedIn": "LinkedIn publication",
  "Outras tarefas": "Other tasks",
  "Na fila": "Queued",
  "Em execução": "Running",
  "Concluída": "Completed",
  "Falhou": "Failed",
  "Cancelada": "Cancelled",
  "Resultado incerto": "Uncertain result",
  "Métricas do estúdio": "Studio metrics",
  "Consumo de": "Usage for",
  "Consumo de IA": "AI usage",
  "Não medido": "Not measured",
  "Apurado": "Settled",
  "Reservado": "Reserved",
  "Estimativa em aberto": "Outstanding estimate",
  "Orçamento usado ou reservado": "Budget used or reserved",
  "de": "of",
  "Valores estimados em dólares a partir das tarifas do app. Confira a cobrança no provedor.": "Amounts are estimates in US dollars based on the app’s configured rates. Check billing with your provider.",
  "Tokens de entrada registrados": "Recorded input tokens",
  "Tokens de saída registrados": "Recorded output tokens",
  "Buscas registradas": "Recorded searches",
  "Editorial": "Editorial",
  "Artigos no estúdio": "Articles in Studio",
  "Versões com alterações não publicadas": "Versions with unpublished changes",
  "Publicados em PT": "Published in Portuguese",
  "Publicados em EN": "Published in English",
  "Atividade do sistema": "System activity",
  "Concluídas neste mês": "Completed this month",
  "Falhas neste mês": "Failed this month",
  "Resultados incertos": "Uncertain results",
  "Tarefas recentes": "Recent tasks",
  "Tarefa": "Task",
  "Estado": "Status",
  "Solicitada (UTC)": "Requested (UTC)",
  "Custo estimado": "Estimated cost",
  "As tarefas aparecem aqui conforme você usa o estúdio.": "Tasks appear here as you use Studio.",
} as const;

const taskNames: Record<string, keyof typeof english> = {
  review: 'Revisão com fontes', translation: 'Tradução', content_translation: 'Tradução de currículo e perfil',
  adaptation_linkedin: 'Adaptação para LinkedIn', adaptation_substack: 'Adaptação para Substack',
  linkedin_publish: 'Publicação no LinkedIn', other: 'Outras tarefas',
};
const statuses: Record<string, keyof typeof english> = {
  queued: 'Na fila', running: 'Em execução', succeeded: 'Concluída',
  failed: 'Falhou', cancelled: 'Cancelada', uncertain: 'Resultado incerto',
};
export default async function MetricsPage({ searchParams }: { searchParams?: Promise<{ window?: string | string[] }> } = {}) {
  await requireOwner();
  const search = await searchParams;
  const window = operationalWindows.find(candidate => candidate === search?.window) ?? '24h';
  const [metrics, locale, operational] = await Promise.all([getStudioMetrics(), getInterfaceLocale(), readOperationalMetrics(window)]);
  const tag = interfaceLanguageTag(locale);
  const t = (text: keyof typeof english) => locale === 'en' ? english[text] : text;
  const currency = new Intl.NumberFormat(tag, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
  const dateTime = new Intl.DateTimeFormat(tag, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
  const cost = (microusd: number) => currency.format(microusd / 1_000_000);
  const limit = Number(readAiConfig()?.monthly ?? 0);
  const total = metrics.costs.settled + metrics.costs.reserved + metrics.costs.uncertain;
  const percent = limit ? Math.round(100 * total / limit) : 0;
  const month = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${metrics.month}-01T00:00:00Z`));
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <div className="studio-stack">
      <h1>{t("Métricas do estúdio")}</h1>
      <p className="studio-meta metrics-period">{t("Consumo de")} {month} · UTC</p>
    </div>

    <StudioOperationalMetrics metrics={operational} locale={locale} window={window} />

    <section className="studio-panel" aria-labelledby="metrics-cost">
      <h2 id="metrics-cost">{t("Consumo de IA")}</h2>
      <dl className="metrics-grid">
        <div><dt>{t("Apurado")}</dt><dd>{metrics.costs.settled || metrics.costs.meteredResponses ? cost(metrics.costs.settled) : t("Não medido")}</dd></div>
        <div><dt>{t("Reservado")}</dt><dd>{metrics.costs.reserved ? cost(metrics.costs.reserved) : "—"}</dd></div>
        <div><dt>{t("Estimativa em aberto")}</dt><dd>{metrics.costs.uncertain ? cost(metrics.costs.uncertain) : "—"}</dd></div>
      </dl>
      {limit > 0 && <div className="studio-inset metrics-budget">
        <label htmlFor="budget-progress">{t("Orçamento usado ou reservado")} · {percent}%</label>
        <progress id="budget-progress" max={limit} value={Math.min(total, limit)} />
        <p className="studio-meta">{total ? cost(total) : "—"} {t("de")} {cost(limit)}</p>
      </div>}
      <p className="metrics-muted">{t("Valores estimados em dólares a partir das tarifas do app. Confira a cobrança no provedor.")}</p>
      {metrics.costs.meteredResponses > 0 && <dl className="metrics-grid">
        <div><dt>{t("Tokens de entrada registrados")}</dt><dd>{metrics.costs.inputTokens.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Tokens de saída registrados")}</dt><dd>{metrics.costs.outputTokens.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Buscas registradas")}</dt><dd>{metrics.costs.searchRequests.toLocaleString(tag)}</dd></div>
      </dl>}
      {metrics.costByKind.length > 0 && <dl className="metrics-breakdown">
        {metrics.costByKind.map(({ kind, microusd }) => <div key={kind}><dt>{Object.hasOwn(taskNames, kind) ? t(taskNames[kind]) : kind}</dt><dd>{microusd ? cost(microusd) : "—"}</dd></div>)}
      </dl>}
    </section>

    <section className="studio-panel" aria-labelledby="metrics-editorial">
      <h2 id="metrics-editorial">{t("Editorial")}</h2>
      <dl className="metrics-grid">
        <div><dt>{t("Artigos no estúdio")}</dt><dd>{metrics.editorial.articles.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Versões com alterações não publicadas")}</dt><dd>{metrics.editorial.drafts.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Publicados em PT")}</dt><dd>{metrics.editorial.publishedPt.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Publicados em EN")}</dt><dd>{metrics.editorial.publishedEn.toLocaleString(tag)}</dd></div>
      </dl>
    </section>

    <section className="studio-panel" aria-labelledby="metrics-jobs">
      <h2 id="metrics-jobs">{t("Atividade do sistema")}</h2>
      <dl className="metrics-grid">
        <div><dt>{t("Na fila")}</dt><dd>{metrics.jobs.queued.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Em execução")}</dt><dd>{metrics.jobs.running.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Concluídas neste mês")}</dt><dd>{metrics.jobs.succeeded.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Falhas neste mês")}</dt><dd>{metrics.jobs.failed.toLocaleString(tag)}</dd></div>
        <div><dt>{t("Resultados incertos")}</dt><dd>{metrics.jobs.uncertain.toLocaleString(tag)}</dd></div>
      </dl>
      <h3 id="metrics-recent">{t("Tarefas recentes")}</h3>
      {metrics.recent.length ? <div className="metrics-table-wrap" role="region" aria-labelledby="metrics-recent" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">{t("Tarefa")}</th><th scope="col">{t("Estado")}</th><th scope="col">{t("Solicitada (UTC)")}</th><th scope="col">{t("Custo estimado")}</th></tr></thead>
          <tbody>{metrics.recent.map((entry) => <tr key={entry.id}>
            <th scope="row">{Object.hasOwn(taskNames, entry.kind) ? t(taskNames[entry.kind]) : entry.kind}</th>
            <td><span className="metrics-status">{Object.hasOwn(statuses, entry.status) ? t(statuses[entry.status]) : entry.status}</span>
              {entry.errorCode && <small className="studio-meta">{entry.errorCode}</small>}</td>
            <td><time className="studio-meta" dateTime={entry.started}>{dateTime.format(new Date(entry.started))}</time></td>
            <td className="metrics-value">{entry.microusd ? cost(entry.microusd) : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="studio-feedback">{t("As tarefas aparecem aqui conforme você usa o estúdio.")}</p>}
    </section>
  </main>;
}
