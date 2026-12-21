import { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { InterfaceLocaleProvider } from '@/features/interface-language/provider';
import { formatStudioTime } from '@/lib/studio-time';
import { BufferSettingsPanel } from '@/features/distribution/settings-panel';
import { ArticleDistributionStatus } from '@/features/distribution/article-panel';
import { PublicationConsequences } from '@/features/publishing/approval-panel';
import type { ArticleDistribution, DistributionDestination, DistributionSettings } from '@/features/distribution/types';

vi.mock('@/features/distribution/actions', () => ({}));
vi.mock('@/features/publishing/actions', () => ({}));

it('announces the exact effect for each channel before confirming publication', () => {
  const show = (channels: ComponentProps<typeof PublicationConsequences>['channels']) =>
    renderToStaticMarkup(createElement(PublicationConsequences, { channels }));
  expect(show([])).toContain('Somente blog');
  for (const [effect, message] of [
    ['draft', 'Criar rascunho no Buffer, sem postar'],
    ['queue', 'Colocar na fila de publicação automática do Buffer'],
    ['approve', 'Preparar uma prévia editável. Nada é enviado ao Buffer sem sua aprovação.'],
  ] as const) {
    const html = show([{ channelId: 'test-x', name: 'X de teste', effect }]);
    expect(html).toContain('X de teste');
    expect(html).toContain(message);
  }
});

const now = new Date().toISOString();
const settings: DistributionSettings = {
  generation: 3, enabled: true, mode: 'draft', accountId: 'account', organizationId: 'org',
  keyExpiry: now.slice(0, 10), providerHealth: 'healthy', checkedAt: now,
  channels: [{ channelId: 'draft', service: 'twitter', name: 'Pessoal', selected: true,
    health: 'healthy', checkedAt: now, canPublish: true, canRead: true }],
};
const destination: DistributionDestination = {
  mode: 'draft', generation: 3, accountId: 'account', organizationId: 'org', channelId: 'draft',
  service: 'twitter', channelName: 'Pessoal', eventId: 'event', requiresApproval: true,
  canConsult: false, dueAt: null, sentAt: null,
  previewVersion: 0, previewFields: null, validationReason: null, validationField: null, canEditPreview: true,
  status: 'awaiting_approval', providerStatus: null, previewText: 'Exact copy https://example.com/pt/artigos/article',
  previewHash: 'a'.repeat(64), approvedAt: null, armedAt: null, checkedAt: null, externalUrl: null, errorCode: null,
};
const event = {
  eventId: 'event', revisionId: 'revision', publicationVersion: 2, locale: 'pt' as const,
  slug: 'article', canonicalUrl: 'https://example.com/pt/artigos/article', publishedAt: now, legacy: false, current: true, canRetryPreview: false,
  destinations: [destination],
};
function article(events: ArticleDistribution['events'], published = true, runtimeMode?: DistributionDestination['mode']) {
  return renderToStaticMarkup(createElement(ArticleDistributionStatus, { distribution: { articleId: 'article', events },
    published, runtimeMode, onApprove: () => {}, approving: null, onRetryPreview: () => {} }));
}

it('shows that missing or mismatched configuration is not active, without any key input', () => {
  for (const [configured, runtimeMode, message] of [
    [false, null, 'Chave não configurada'], [true, 'live', 'Modo alterado no servidor'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(BufferSettingsPanel, { initial: { observedAt: Date.parse(now), configured, runtimeMode, settings } }));
    expect(html).toContain(message);
    expect(html).not.toContain('Conexão ativa');
    expect(html).not.toMatch(/type="(?:password|text)"|n8n|<pre>/);
  }
});

it('explains separate provider health, expiry, permissions and reconnection', () => {
  for (const [providerHealth, text] of [
    ['invalid_key', 'Chave inválida ou revogada'], ['insufficient_scope', 'Permissões insuficientes'],
    ['unknown', 'Conexão ainda não verificada'], ['rate_limited', 'Limite de chamadas atingido'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(BufferSettingsPanel, { initial: { observedAt: Date.parse(now), configured: true, runtimeMode: 'draft',
      settings: { ...settings, providerHealth, channels: [{ ...settings.channels[0], health: 'disconnected' }] } } }));
    expect(html).toContain(text);
    expect(html).toContain('Reconecte no Buffer');
    expect(html).toContain('Validade informada');
    expect(html).not.toContain('Conexão ativa');
  }
});

it('does not report disabled, stale or future health observations as active', () => {
  for (const overrides of [{ enabled: false }, { checkedAt: '2000-01-01T00:00:00.000Z' }, { checkedAt: '2099-01-01T00:00:00.000Z' }]) {
    const html = renderToStaticMarkup(createElement(BufferSettingsPanel, { initial: { observedAt: Date.parse(now), configured: true, runtimeMode: 'draft',
      settings: { ...settings, ...overrides } } }));
    expect(html).not.toContain('Conexão ativa');
  }
});

it('offers manual recovery of an empty local failure and leaves an uncertain attempt read-only', () => {
  const failed: DistributionDestination = { ...destination, status: 'error', errorCode: 'INVALID_PREVIEW',
    validationReason: 'hook_too_long', validationField: 'hook', previewText: null, previewHash: null };
  const local = article([{ ...event, destinations: [failed], canRetryPreview: true }]);
  expect(local).toContain('Editar prévia');
  expect(local).toContain('A abertura deve ter no máximo dez palavras.');
  expect(local).toContain('Tentar gerar prévia novamente');

  const html = article([{ ...event, destinations: [{ ...destination, status: 'uncertain', armedAt: now }] }]);
  const uncertain = { canRetry: html.includes('Tentar gerar prévia novamente') };
  expect(uncertain.canRetry).toBe(false);
  expect(html).not.toContain('Editar prévia');
  expect(html).toContain('Confira no Buffer');

  const rejected = article([{ ...event, destinations: [{ ...destination, status: 'error',
    armedAt: now, errorCode: 'PROVIDER_REJECTED' }] }]);
  expect(rejected).toContain('O Buffer recusou a solicitação.');
  expect(rejected).not.toContain('Editar prévia');
});

it('shows a field-specific failure only on the affected destination and gives batch guidance elsewhere', () => {
  const failed: DistributionDestination = { ...destination, status: 'error', errorCode: 'INVALID_PREVIEW' };
  const html = article([{ ...event, destinations: [
    failed,
    { ...failed, service: 'linkedin', channelId: 'second', channelName: 'Trabalho',
      validationReason: 'prohibited_copy', validationField: 'takeaway' },
  ] }]);
  const [, unaffected, affected] = html.split('<li class="studio-inset studio-distribution-card">');
  expect(unaffected).toContain('A geração não pôde concluir as prévias.');
  expect(unaffected).not.toContain('Remova links');
  expect(affected).toContain('Fechamento. Remova links, menções, hashtags ou formatação deste campo.');
});

it('offers approval only for the exact current unarmed copy, not external approval or old copies', () => {
  expect(article([event])).toContain('Aprovar envio ao Buffer');
  expect(article([event])).toContain(destination.previewText);
  expect(article([{ ...event, current: false }])).not.toContain('Aprovar envio ao Buffer');
  for (const change of [{ providerStatus: 'needs_approval' as const }, { armedAt: now }, { previewHash: null }]) {
    expect(article([{ ...event, destinations: [{ ...destination, ...change }] }])).not.toContain('Aprovar envio ao Buffer');
  }
});

it('preserves actual status and refuses arbitrary links; withdrawal does not erase external posts', () => {
  const destinations = [
    { ...destination, channelId: 'draft', status: 'draft', providerStatus: 'draft' },
    { ...destination, channelId: 'schedule', status: 'scheduled', providerStatus: 'scheduled' },
    { ...destination, channelId: 'sent', status: 'sent', providerStatus: 'sent', externalUrl: 'https://x.com/example/status/123' },
    { ...destination, channelId: 'uncertain', status: 'uncertain', externalUrl: 'https://invalid.example/123' },
  ] satisfies DistributionDestination[];
  const html = article([{ ...event, current: false, destinations }], false);
  for (const text of ['Rascunho no Buffer · não publicado', 'Agendado no Buffer', 'Publicado no canal',
    'Resultado incerto. Confira no Buffer antes de publicar novamente.', 'Retirar do blog não remove', 'https://x.com/example/status/123']) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/invalid\.example|Tentar entrega novamente|Aprovar envio ao Buffer/);
});

it('offers retry only with current authoritative eligibility and matching server mode', () => {
  const failure: DistributionDestination = { ...destination, status: 'error', errorCode: 'PREVIEW_FAILED', previewText: null, previewHash: null };
  const failedEvent = { ...event, destinations: [failure] };
  expect(article([failedEvent])).not.toContain('Tentar gerar prévia novamente');
  expect(article([{ ...failedEvent, canRetryPreview: true }])).toContain('Tentar gerar prévia novamente');
  expect(article([{ ...failedEvent, canRetryPreview: true, current: false }])).not.toContain('Tentar gerar prévia novamente');
  expect(article([{ ...failedEvent, canRetryPreview: true }], true, 'live')).not.toContain('Tentar gerar prévia novamente');
});

function renderEnglish(element: ReactElement) {
  const properties = { locale: 'en' } as ComponentProps<typeof InterfaceLocaleProvider>;
  return renderToStaticMarkup(createElement(InterfaceLocaleProvider, properties, element));
}

it('shows English distribution controls but preserves the exact preview text', () => {
  const panel = renderEnglish(createElement(BufferSettingsPanel, {
    initial: { observedAt: Date.parse(now), configured: true, runtimeMode: 'draft', settings },
  }));
  expect(panel).toContain('Buffer distribution');
  expect(panel).toContain('Verify connection');
  const articleHtml = renderEnglish(createElement(ArticleDistributionStatus, {
    distribution: { articleId: 'article', events: [event] }, published: true, onApprove: () => {}, approving: null,
  }));
  expect(articleHtml).toContain('Approve sending to Buffer');
  expect(articleHtml).toContain(destination.previewText);
  expect(articleHtml).toContain('Pessoal');
});

it('keeps the unclear external outcome warning visible in English', () => {
  const events = [{ ...event, destinations: [{ ...destination, status: 'uncertain' as const }] }];
  const html = renderEnglish(createElement(ArticleDistributionStatus, {
    distribution: { articleId: 'article', events }, published: true, onApprove: () => {}, approving: null,
  }));
  expect(html).toContain('Uncertain outcome. Check Buffer before publishing again.');
  expect(html).not.toContain('Approve sending to Buffer');
});

it('shows only recorded times as expected or confirmed in Brasília', () => {
  expect(formatStudioTime('2026-12-19T01:05:00Z', 'pt')).toContain('22h05');
  const destinations = [
    { ...destination, channelId: 'schedule', status: 'scheduled', providerStatus: 'scheduled', dueAt: '2026-12-19T01:05:00Z' },
    { ...destination, channelId: 'sent', status: 'sent', providerStatus: 'sent', sentAt: '2026-12-19T02:06:00Z' },
    { ...destination, channelId: 'disabled', status: 'skipped' },
    { ...destination, channelId: 'retired', status: 'retired' },
  ] satisfies DistributionDestination[];
  const html = article([{ ...event, destinations }]);
  for (const text of ['Previsto em', '18/12/2026', '22h05', 'Brasília', 'Confirmado em', '23h06', 'Não distribuído', 'Distribuição encerrada']) {
    expect(html).toContain(text);
  }
});

it('offers provider consultation only for eligible cards and guides unknown receipts to Buffer', () => {
  const destinations = [
    { ...destination, status: 'awaiting_approval', providerStatus: 'needs_approval', canConsult: true, checkedAt: '2026-12-19T01:05:00Z' },
    { ...destination, channelId: 'sending', status: 'sending', providerStatus: 'sending', canConsult: true },
    { ...destination, channelId: 'uncertain', status: 'uncertain' },
  ] satisfies DistributionDestination[];
  const html = renderToStaticMarkup(createElement(ArticleDistributionStatus, {
    distribution: { articleId: 'article', events: [{ ...event, destinations }] },
    published: true, runtimeMode: 'draft', onApprove: () => {}, approving: null, onConsult: () => {},
  }));
  expect(html.match(/Consultar Buffer/g)).toHaveLength(1);
  expect(html).toContain('Última consulta bem-sucedida');
  expect(html).toContain('Sem identificador confirmado');
  expect(html).toContain('https://publish.buffer.com/');
});
