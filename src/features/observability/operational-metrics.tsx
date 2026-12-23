import Link from 'next/link';
import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';
import { operationalWindows, type OperationalMetrics, type OperationalWindow } from './studio-read';
import { diagnosticStageLabel } from './studio-labels';

const copy = {
  pt: {
    title: 'Operação', windows: 'Período de métricas operacionais',
    queues: 'Filas prontas para execução', age: 'Maior espera',
    stages: 'Desempenho por etapa', details: 'Mais métricas da etapa', stage: 'Etapa', failure: 'Falhas terminais', retry: 'Novas tentativas',
    blocked: 'Bloqueios', uncertain: 'Resultados incertos', rate: 'Taxa de falhas terminais', samples: 'Amostras',
    delivery: 'Distribuição observada', preview: 'Prévias prontas', draft: 'Rascunhos aceitos',
    scheduled: 'Agendamentos', published: 'Publicações confirmadas',
    usage: 'Uso de IA no período', measured: 'Solicitações apuradas', cost: 'Custo estimado apurado',
    input: 'Tokens de entrada', output: 'Tokens de saída', searches: 'Buscas',
    unmeasured: 'Não medido', empty: 'Nenhum diagnóstico registrado no período.',
    error: 'Não foi possível carregar as métricas operacionais.',
    editorial: 'Revisão editorial', deliveryQueue: 'Envio ao Buffer', previewQueue: 'Prévia', reconciliation: 'Verificação no Buffer',
  },
  en: {
    title: 'Operations', windows: 'Operations metrics window',
    queues: 'Queues ready to run', age: 'Longest wait',
    stages: 'Stage performance', details: 'More stage metrics', stage: 'Stage', failure: 'Terminal failures', retry: 'Retries',
    blocked: 'Blocked', uncertain: 'Uncertain results', rate: 'Terminal failure rate', samples: 'Samples',
    delivery: 'Observed distribution', preview: 'Previews ready', draft: 'Drafts accepted',
    scheduled: 'Scheduled', published: 'Confirmed publications',
    usage: 'AI usage in this window', measured: 'Settled requests', cost: 'Estimated settled cost',
    input: 'Input tokens', output: 'Output tokens', searches: 'Searches',
    unmeasured: 'Not measured', empty: 'No diagnostics recorded in this window.',
    error: 'Could not load operational metrics.',
    editorial: 'Editorial review', deliveryQueue: 'Buffer delivery', previewQueue: 'Preview', reconciliation: 'Buffer checks',
  },
} as const;

export function StudioOperationalMetrics({ metrics, locale, window }: {
  metrics: OperationalMetrics | null; locale: InterfaceLocale; window: OperationalWindow;
}) {
  const t = copy[locale];
  const tag = interfaceLanguageTag(locale);
  const num = (value: number | null, options?: Intl.NumberFormatOptions) =>
    value === null ? '—' : new Intl.NumberFormat(tag, options).format(value);
  const duration = (value: number | null, unit: 'second' | 'millisecond') =>
    num(value, { style: 'unit', unit, maximumFractionDigits: 1 });
  const costs = (value: number | null) => value === null ? t.unmeasured :
    num(value / 1_000_000, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
  const queueLabel = { editorial: t.editorial, preview: t.previewQueue, delivery: t.deliveryQueue, reconciliation: t.reconciliation };
  return <section className="studio-panel studio-stack" aria-labelledby="metrics-operations">
    <header className="metrics-operation-header">
      <h2 id="metrics-operations">{t.title}</h2>
      <nav className="metrics-operation-windows" aria-label={t.windows}>
        {operationalWindows.map(option => <Link key={option} className={option === window ? 'studio-button studio-button--primary' : 'studio-button'} href={`?window=${option}#metrics-operations`}
          aria-current={option === window ? 'page' : undefined}>{option}</Link>)}
      </nav>
    </header>
    {!metrics ? <p className="studio-feedback" role="status">{t.error}</p> : <>
      <section className="studio-stack studio-panel-divider" aria-labelledby="metrics-operations-queues">
        <h3 id="metrics-operations-queues">{t.queues}</h3>
        <dl className="metrics-grid">
          {metrics.queues.map(queue => <div key={queue.queue}>
            <dt>{queueLabel[queue.queue]}</dt>
            <dd>{num(queue.backlog)}</dd>
            <dd className="metrics-queue-age">{t.age}: {duration(queue.oldestSeconds, 'second')}</dd>
          </div>)}
        </dl>
      </section>
      <section className="studio-stack studio-panel-divider">
        <h3 id="metrics-operations-stages">{t.stages}</h3>
        {metrics.stages.length ? <>
          <ul className="metrics-operation-stage-cards" aria-labelledby="metrics-operations-stages">
            {metrics.stages.map(stage => <li className="studio-inset studio-stack" key={stage.stage}>
              <h4>{diagnosticStageLabel(stage.stage, locale)}</h4>
              <dl className="metrics-breakdown">
                <div><dt>{t.failure}</dt><dd>{num(stage.failures)}</dd></div>
                <div><dt>p95</dt><dd>{duration(stage.p95Ms, 'millisecond')}</dd></div>
              </dl>
              <details className="studio-history-details">
                <summary>{t.details}</summary>
                <dl className="metrics-breakdown">
                  <div><dt>{t.retry}</dt><dd>{num(stage.retries)}</dd></div>
                  <div><dt>{t.blocked}</dt><dd>{num(stage.blocked)}</dd></div>
                  <div><dt>{t.uncertain}</dt><dd>{num(stage.uncertain)}</dd></div>
                  <div><dt>{t.rate}</dt><dd>{num(stage.failureRate, { style: 'percent', maximumFractionDigits: 1 })}</dd></div>
                  <div><dt>p50</dt><dd>{duration(stage.p50Ms, 'millisecond')}</dd></div>
                  <div><dt>{t.samples}</dt><dd>{num(stage.samples)}</dd></div>
                </dl>
              </details>
            </li>)}
          </ul>
          <div className="metrics-table-wrap metrics-operation-stage-table" role="region" aria-labelledby="metrics-operations-stages" tabIndex={0}>
          <table>
            <thead><tr>
              {[t.stage,t.failure,t.retry,t.blocked,t.uncertain,t.rate,'p50','p95',t.samples].map(label => <th scope="col" key={label}>{label}</th>)}
            </tr></thead>
            <tbody>{metrics.stages.map(stage => <tr key={stage.stage}>
              <th scope="row">{diagnosticStageLabel(stage.stage, locale)}</th>
              <td>{num(stage.failures)}</td><td>{num(stage.retries)}</td><td>{num(stage.blocked)}</td>
              <td>{num(stage.uncertain)}</td><td>{num(stage.failureRate, { style: 'percent', maximumFractionDigits: 1 })}</td>
              <td>{duration(stage.p50Ms, 'millisecond')}</td><td>{duration(stage.p95Ms, 'millisecond')}</td><td>{num(stage.samples)}</td>
            </tr>)}</tbody>
          </table>
        </div></> : <p className="studio-meta">{t.empty}</p>}
      </section>
      <section className="studio-stack studio-panel-divider" aria-labelledby="metrics-operations-delivery">
        <h3 id="metrics-operations-delivery">{t.delivery}</h3>
        <dl className="metrics-grid">
          {(['preview', 'draft', 'scheduled', 'published'] as const).map(kind =>
            <div key={kind}><dt>{t[kind]}</dt><dd>{num(metrics.delivery[kind])}</dd></div>)}
        </dl>
      </section>
      <section className="studio-stack studio-panel-divider" aria-labelledby="metrics-operations-usage">
        <h3 id="metrics-operations-usage">{t.usage}</h3>
        <dl className="metrics-grid">
          <div><dt>{t.cost}</dt><dd className={metrics.usage.costMicrousd === null ? "metrics-unmeasured" : undefined}>{costs(metrics.usage.costMicrousd)}</dd></div>
          <div><dt>{t.measured}</dt><dd>{num(metrics.usage.measured)}</dd></div>
          <div><dt>{t.input}</dt><dd>{num(metrics.usage.inputTokens)}</dd></div>
          <div><dt>{t.output}</dt><dd>{num(metrics.usage.outputTokens)}</dd></div>
          <div><dt>{t.searches}</dt><dd>{num(metrics.usage.searches)}</dd></div>
        </dl>
      </section>
    </>}
  </section>;
}
