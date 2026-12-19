import { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { InterfaceLocaleProvider } from '@/features/interface-language/provider';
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
    ['approve', 'Gerar nova prévia. Enviar só após sua aprovação neste canal'],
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
  status: 'awaiting_approval', providerStatus: null, previewText: 'Exact copy https://example.com/pt/artigos/article',
  previewHash: 'a'.repeat(64), approvedAt: null, armedAt: null, checkedAt: null, externalUrl: null, errorCode: null,
};
const event = {
  eventId: 'event', revisionId: 'revision', publicationVersion: 2, publishedAt: now, legacy: false, current: true, canRetryPreview: false,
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

it('offers approval only for the exact current unarmed copy, not external approval or old copies', () => {
  expect(article([event])).toContain('Aprovar esta prévia');
  expect(article([event])).toContain(destination.previewText);
  expect(article([{ ...event, current: false }])).not.toContain('Aprovar esta prévia');
  for (const change of [{ providerStatus: 'needs_approval' as const }, { armedAt: now }, { previewHash: null }]) {
    expect(article([{ ...event, destinations: [{ ...destination, ...change }] }])).not.toContain('Aprovar esta prévia');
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
  expect(html).not.toMatch(/invalid\.example|Tentar entrega novamente|Aprovar esta prévia/);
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
  expect(articleHtml).toContain('Approve this preview');
  expect(articleHtml).toContain(destination.previewText);
  expect(articleHtml).toContain('Pessoal');
});

it('keeps the unclear external outcome warning visible in English', () => {
  const events = [{ ...event, destinations: [{ ...destination, status: 'uncertain' as const }] }];
  const html = renderEnglish(createElement(ArticleDistributionStatus, {
    distribution: { articleId: 'article', events }, published: true, onApprove: () => {}, approving: null,
  }));
  expect(html).toContain('Uncertain outcome. Check Buffer before publishing again.');
  expect(html).not.toContain('Approve this preview');
});
