import type { Owner } from '@/features/auth/owner';
import type { Revision } from '@/features/articles/types';
import { listChannelVersions } from './service';
import { ChannelDraftForm, ChannelGenerationForm, ManualPublicationForm } from './forms';
import { readAiConfig } from '@/features/ai/budget';
import { LinkedInPublicationPanel } from './linkedin/panel';
import type { ChannelVersion } from './types';
import { latestJob } from '@/features/jobs/queue';
import { jobStatusLabels } from '@/features/jobs/types';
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
  return <section className="studio-stack" aria-labelledby="channel-title">
    <div className="studio-panel">
      <h2 id="channel-title">Canais externos</h2>
      <p>Exporte rascunhos do Substack. A exportação não publica. Registre a URL depois da publicação manual.</p>
      <dl className="studio-channel-status">
        <div>
          <dt>LinkedIn</dt>
          <dd className="studio-meta">{linkedinJob ? jobStatusLabels[linkedinJob.status] : 'sem solicitação'}{linkedinJob?.errorCode ? ` (${linkedinJob.errorCode})` : ''}</dd>
        </div>
        <div>
          <dt>Substack</dt>
          <dd className="studio-meta">{substackJob ? jobStatusLabels[substackJob.status] : 'sem solicitação'}{substackJob?.errorCode ? ` (${substackJob.errorCode})` : ''}</dd>
        </div>
      </dl>
      {!canGenerate && <p className="studio-feedback" role="status">Configure a IA para gerar rascunhos de canais.</p>}
      <div className="studio-actions">
        <a className="studio-button" href={`/studio/distribution/${revision.id}`}>Atualizar estado</a>
        <ChannelGenerationForm revisionId={revision.id} channel="linkedin" disabled={!canGenerate} />
        <ChannelGenerationForm revisionId={revision.id} channel="substack" disabled={!canGenerate} />
      </div>
      {!versions.length && <p className="studio-feedback">Nenhum rascunho de canal ainda.</p>}
    </div>
    {versions.map((version: ChannelVersion) => {
      const manualRecord = manualByVersion.get(version.id);
      return <section key={version.id} className="studio-panel" aria-labelledby={`channel-${version.id}`}>
        <h3 id={`channel-${version.id}`}>
          {version.channel === 'linkedin' ? 'LinkedIn' : 'Substack'} · <span className="studio-meta">{version.locale.toUpperCase()}</span>
        </h3>
        <ChannelDraftForm versionId={version.id} initialBody={version.body} locale={version.locale} />
        <div className="studio-actions">
          <a className="studio-button" href={`/api/exports/${version.id}?format=md`}>Baixar Markdown</a>
          <a className="studio-button" href={`/api/exports/${version.id}?format=html`}>Baixar HTML</a>
        </div>
        {version.channel === 'substack' && (manualRecord
          ? <p className="studio-feedback" role="status">Publicação manual registrada pelo autor: <a href={manualRecord.url}>{manualRecord.url}</a></p>
          : <ManualPublicationForm versionId={version.id} />)}
        {version === latestLinkedIn && <LinkedInPublicationPanel owner={owner} version={version} />}
      </section>;
    })}
  </section>;
}
