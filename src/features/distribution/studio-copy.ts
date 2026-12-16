import type { ChannelService } from './types';

export const bufferDashboard = 'https://publish.buffer.com/';
export const channelServiceLabels: Record<ChannelService, string> = {
  twitter: 'X', linkedin: 'LinkedIn', substack: 'Substack Notes',
};

const localDate = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
export function formatDistributionCheck(value: string | null): string {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? localDate.format(timestamp) : 'Ainda não verificado';
}
