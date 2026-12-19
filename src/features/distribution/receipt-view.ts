import type { DistributionDestination } from './types';

function safePostLink(destination: DistributionDestination): string | null {
  if (!destination.externalUrl || destination.providerStatus !== 'sent') return null;
  try {
    const url = new URL(destination.externalUrl);
    const hosts = { twitter: ['x.com', 'twitter.com'], linkedin: ['linkedin.com'], substack: ['substack.com'] };
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      hosts[destination.service]?.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)) ? url.href : null;
  } catch { return null; }
}

export function bufferReceiptView(destination: DistributionDestination) {
  const hasExternalApproval = destination.status === 'awaiting_approval' && destination.providerStatus === 'needs_approval';
  const scheduled = destination.status === 'scheduled';
  const sent = destination.status === 'sent';
  return {
    hasExternalApproval,
    scheduledAt: scheduled ? destination.dueAt : null,
    sentAt: sent ? destination.sentAt : null,
    postLink: sent ? safePostLink(destination) : null,
    showBufferLink: hasExternalApproval || scheduled || destination.status === 'draft'
      || destination.status === 'uncertain' || (destination.status === 'error' && (destination.providerStatus === 'error' || destination.errorCode === 'PROVIDER_REJECTED')),
    canConsult: destination.canConsult && (hasExternalApproval || scheduled || destination.status === 'draft'),
  };
}
