import { z } from 'zod';
import { siteIdentityInput } from './site-identity';

export const sectionSchema = z.enum(['profile', 'identity']);
export const localeSchema = z.enum(['pt', 'en']);
export type SettingsSection = z.infer<typeof sectionSchema>;

const profileLocal = z.strictObject({ title: z.string(), bio: z.string() });
const identityLocal = z.strictObject({ slogan: z.string() });
const profileShared = z.strictObject({ github_url: z.string(), linkedin_url: z.string() });
const identityShared = z.strictObject({ site_title: z.string(), browser_title: z.string() });
export const profileLocalInput = z.strictObject({
  title: z.string().trim().min(1).max(100),
  bio: z.string().trim().max(3000),
});
export const identityLocalInput = z.strictObject({ slogan: siteIdentityInput.shape.slogan_pt });
export const profileSharedInput = z.strictObject({
  github_url: z.string().trim().max(200).regex(/^(?:https:\/\/github\.com\/[A-Za-z\d-]+\/?|)$/),
  linkedin_url: z.string().trim().max(200).regex(/^(?:https:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z\d_%.-]+\/?|)$/),
});
export const identitySharedInput = z.strictObject({
  site_title: siteIdentityInput.shape.site_title, browser_title: siteIdentityInput.shape.browser_title,
});

const common = {
  revision: z.number().int().min(0).max(2_147_483_647),
  sourceLocale: localeSchema,
  isPublished: z.boolean(),
};
// These are read-only language seeds; the editor holds just one mutable text buffer.
export const settingsDraftSchema = z.discriminatedUnion('section', [
  z.object({ ...common, section: z.literal('profile'), localized: z.record(localeSchema, profileLocal), shared: profileShared }),
  z.object({ ...common, section: z.literal('identity'), localized: z.record(localeSchema, identityLocal), shared: identityShared }),
]);
type State = z.infer<typeof settingsDraftSchema>;
export type SettingsDraft<S extends SettingsSection = SettingsSection> = Extract<State, { section: S }>;
export type SettingsLocalized = State['localized']['pt'];
export type SettingsShared = State['shared'];

const saveFields = { revision: common.revision, locale: localeSchema };
export const settingsSaveSchema = z.discriminatedUnion('section', [
  z.strictObject({ ...saveFields, section: z.literal('profile'), localized: profileLocalInput, shared: profileShared }),
  z.strictObject({ ...saveFields, section: z.literal('identity'), localized: identityLocalInput, shared: identityShared }),
]);
export type SettingsSave = z.input<typeof settingsSaveSchema>;
