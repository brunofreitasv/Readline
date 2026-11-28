import type { Owner } from '@/features/auth/owner';
import type { Revision } from '@/features/articles/types';
import { listChannelVersions } from './service';
import { ChannelDraftForm, ChannelGenerationForm, ManualPublicationForm } from './forms';
import { readAiConfig } from '@/features/ai/budget';
import { LinkedInPublicationPanel } from './linkedin/panel';
import type { ChannelVersion } from './types';
import { latestJob } from '@/features/jobs/queue';
import { createClient } from '@/lib/supabase/server';

export async function ChannelPanel({ owner, revision }: { owner: Owner; revision: Revision }) {
  const versions = await listChannelVersions(owner, revision.id);
  const latestLinkedIn = versions.find((version) => version.channel === 'linkedin');
  const client = await createClient();
  const [{ data: records }, linkedinJob, substackJob] = await Promise.all([
    client.from('manual_channel_publications').select('version_id,url,recorded_at').in('version_id', versions.map((version) => version.id)),
    latestJob(owner, 'adaptation_linkedin', revision.id), latestJob(owner, 'adaptation_substack', revision.id),
  ]);
  const manualByVersion = new Map((records ?? []).map((record) => [record.version_id, record]));
  const canGenerate = Boolean(readAiConfig());
  return <section aria-labelledby="channel-title">
    <h2 id="channel-title">Canais externos</h2>
    <p>Exporte rascunhos do Substack. A exportação não publica. Registre a URL depois da publicação manual.</p>
    <p>LinkedIn: {linkedinJob?.status ?? 'sem solicitação'}{linkedinJob?.errorCode ? ` (${linkedinJob.errorCode})` : ''} · Substack: {substackJob?.status ?? 'sem solicitação'}{substackJob?.errorCode ? ` (${substackJob.errorCode})` : ''}</p>
    <a href={`/studio/distribution/${revision.id}`}>Atualizar estado</a>
    {!canGenerate && <p>Configure a IA para gerar rascunhos de canais.</p>}
    <div>
      <ChannelGenerationForm revisionId={revision.id} channel="linkedin" disabled={!canGenerate} />
      <ChannelGenerationForm revisionId={revision.id} channel="substack" disabled={!canGenerate} />
    </div>
    {!versions.length ? <p>Nenhum rascunho de canal ainda.</p> : <ul>
      {versions.map((version: ChannelVersion) => <li key={version.id}>
        <h3>{version.channel === 'linkedin' ? 'LinkedIn' : 'Substack'} · {version.locale.toUpperCase()}</h3>
        <ChannelDraftForm versionId={version.id} initialBody={version.body} />
        <a href={`/api/exports/${version.id}?format=md`}>Baixar Markdown</a>{' · '}
        <a href={`/api/exports/${version.id}?format=html`}>Baixar HTML</a>
        {version.channel === 'substack' && (manualByVersion.has(version.id)
          ? <p>Publicação manual registrada pelo autor: <a href={manualByVersion.get(version.id)!.url}>{manualByVersion.get(version.id)!.url}</a></p>
          : <ManualPublicationForm versionId={version.id} />)}
      </li>)}
    </ul>}
    {latestLinkedIn && <LinkedInPublicationPanel owner={owner} version={latestLinkedIn} />}
  </section>;
}
