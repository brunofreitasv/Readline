import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import { getMonthlyUsage } from '@/features/settings/service';
import { getSettingsDraft } from '@/features/settings/draft-service';
import { SettingsViews } from '@/features/settings/settings-views';
import { ProfileForm } from '@/features/settings/profile-form';
import { SiteIdentityForm } from '@/features/settings/site-identity-form';

import { BufferSettingsPanel } from '@/features/distribution/settings-panel';
import { bufferSettingsView } from '@/features/distribution/settings-view-model';
import { getBufferSettings } from '@/features/distribution/repository';

const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

export default async function SettingsPage() {
  const owner = await requireOwner();
  const [profile, identity, monthlyUsage, distribution] = await Promise.all([
    getSettingsDraft('profile'), getSettingsDraft('identity'), getMonthlyUsage(),
    getBufferSettings(owner).catch(() => null),
  ]);
  const config = readAiConfig();
  const buffer = bufferSettingsView(distribution);
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>Configurações</h1><p>Gerencie seu perfil, identidade, consumo de IA e distribuição.</p></div>
    <SettingsViews profile={<ProfileForm draft={profile} />}
      identity={<SiteIdentityForm draft={identity} />} usage={<section className="studio-panel" aria-labelledby="settings-ai">
      <h2 id="settings-ai">Consumo de IA</h2>
      <p>Este mês, em UTC, incluindo reservas pendentes: {usd.format(monthlyUsage / 1_000_000)}.</p>
      <p className="studio-meta">{config ? `${config.model} · limite estimado ${usd.format(Number(config.monthly) / 1_000_000)}` : 'IA desativada'}</p>
    </section>} distribution={<BufferSettingsPanel initial={buffer} />} />
  </main>;
}
