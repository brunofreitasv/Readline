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

import { readInterfaceLocale } from '@/features/interface-language/service';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { InterfaceLanguageForm } from '@/features/interface-language/form';
import { settingsCopy } from '@/features/settings/interface-copy';

export default async function SettingsPage() {
  const owner = await requireOwner();
  const [profile, identity, monthlyUsage, distribution, language] = await Promise.all([
    getSettingsDraft('profile'), getSettingsDraft('identity'), getMonthlyUsage(),
    getBufferSettings(owner).catch(() => null), readInterfaceLocale(),
  ]);
  const locale = language ?? 'pt';
  const copy = settingsCopy[locale];
  const usd = new Intl.NumberFormat(interfaceLanguageTag(locale), { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
  const config = readAiConfig();
  const buffer = bufferSettingsView(distribution);
  return <main className="studio-main studio-flow studio-edit-workspace" id="studio-content" tabIndex={-1}>
    <div className="studio-edit-heading"><h1>{copy.title}</h1><p>{copy.description}</p></div>
    <SettingsViews profile={<ProfileForm draft={profile} />}
      identity={<SiteIdentityForm draft={identity} />} language={<InterfaceLanguageForm saved={language} />}
      usage={<section className="studio-panel" aria-labelledby="settings-ai">
      <h2 id="settings-ai">{copy.usage}</h2>
      <p>{copy.month(usd.format(monthlyUsage / 1_000_000))}</p>
      <p className="studio-meta">{config ? `${config.model} · ${copy.budget(usd.format(Number(config.monthly) / 1_000_000))}` : copy.disabled}</p>
    </section>} distribution={<BufferSettingsPanel initial={buffer} />} />
  </main>;
}
