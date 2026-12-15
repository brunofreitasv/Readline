import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import { getMonthlyUsage } from '@/features/settings/service';
import { getSettingsDraft, getSettingsRecovery } from '@/features/settings/draft-service';
import { SettingsHistory } from '@/features/settings/settings-history';
import { SettingsViews } from '@/features/settings/settings-views';
import { ProfileForm } from '@/features/settings/profile-form';
import { SiteIdentityForm } from '@/features/settings/site-identity-form';

const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

export default async function SettingsPage() {
  await requireOwner();
  const [profile, identity, monthlyUsage, profileRecovery, identityRecovery] = await Promise.all([
    getSettingsDraft('profile'), getSettingsDraft('identity'), getMonthlyUsage(),
    getSettingsRecovery('profile'), getSettingsRecovery('identity'),
  ]);
  const config = readAiConfig();
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>Configurações</h1><p>Gerencie seu perfil, identidade e consumo de IA.</p></div>
    <SettingsViews profile={<>
      <ProfileForm draft={profile} />
      <SettingsHistory recovery={profileRecovery} />
    </>} identity={<>
      <SiteIdentityForm draft={identity} />
      <SettingsHistory recovery={identityRecovery} />
    </>} usage={<section className="studio-panel" aria-labelledby="settings-ai">
      <h2 id="settings-ai">Consumo de IA</h2>
      <p>Este mês, em UTC, incluindo reservas pendentes: {usd.format(monthlyUsage / 1_000_000)}.</p>
      <p className="studio-meta">{config ? `${config.model} · limite estimado ${usd.format(Number(config.monthly) / 1_000_000)}` : 'IA desativada'}</p>
    </section>} />
  </main>;
}
