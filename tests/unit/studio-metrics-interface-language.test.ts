import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import MetricsPage from '@/app/studio/metrics/page';
import type { InterfaceLocale } from '@/features/interface-language/locale';

const state = vi.hoisted(() => ({ locale: 'pt' as InterfaceLocale }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));
vi.mock('@/features/ai/budget', () => ({ readAiConfig: () => null }));
vi.mock('@/features/interface-language/service', () => ({ getInterfaceLocale: async () => state.locale }));
vi.mock('@/features/settings/metrics', () => ({
  getStudioMetrics: async () => ({
    month: '2026-12',
    costs: { settled: 1_250_000, reserved: 0, uncertain: 0, meteredResponses: 1, inputTokens: 1000, outputTokens: 20, searchRequests: 1 },
    costByKind: [{ kind: 'review', microusd: 1_250_000 }],
    editorial: { articles: 2, drafts: 0, publishedPt: 1, publishedEn: 1 },
    jobs: { queued: 0, running: 0, succeeded: 1, failed: 0, uncertain: 0 },
    recent: [{ id: 'fixture', kind: 'review', status: 'succeeded', started: '2026-12-17T14:32:02Z', microusd: 1_250_000 }],
  }),
}));

it.each([
  ['en', 'Studio metrics', 'December 2026', '$1.25', '1,000', 'Completed', 'Review with sources'],
  ['pt', 'Métricas do estúdio', 'dezembro de 2026', '1,25', '1.000', 'Concluída', 'Revisão com fontes'],
] as const)('renders %s metrics with localized statements, money, numbers, and dates', async (locale, title, month, amount, count, status, kind) => {
  state.locale = locale;
  const html = renderToStaticMarkup(await MetricsPage());
  for (const text of [title, month, amount, count, status, kind]) expect(html).toContain(text);
  expect(html).toContain('dateTime="2026-12-17T14:32:02Z"');
});
