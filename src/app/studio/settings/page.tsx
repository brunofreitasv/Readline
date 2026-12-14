import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import { getMonthlyUsage } from '@/features/settings/service';
import { getSettingsDraft } from '@/features/settings/draft-service';
import { ProfileForm } from '@/features/settings/profile-form';
import { SiteIdentityForm } from '@/features/settings/site-identity-form';

const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

export default async function SettingsPage() {
  await requireOwner();
  const [profile, identity, monthlyUsage] = await Promise.all([
    getSettingsDraft('profile'), getSettingsDraft('identity'), getMonthlyUsage(),
  ]);
  const config = readAiConfig();
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Configurações</h1>
    <ProfileForm draft={profile} />
    <SiteIdentityForm draft={identity} />
    <section className="studio-panel" aria-labelledby="settings-ai">
      <h2 id="settings-ai">Consumo de IA</h2>
      <p>Este mês, em UTC, incluindo reservas pendentes: {usd.format(monthlyUsage / 1_000_000)}.</p>
      <p className="studio-meta">{config ? `${config.model} · limite estimado ${usd.format(Number(config.monthly) / 1_000_000)}` : 'IA desativada'}</p>
    </section>
  </main>;
}
