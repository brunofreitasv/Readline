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
  revision: z.number().int().nonnegative(),
  sourceLocale: localeSchema,
  sourceVersion: z.number().int().nonnegative(),
  translationSourceVersion: z.number().int().nullable(),
  activeRequestId: z.uuid().nullable(),
  preparationStatus: z.enum(['missing', 'stale', 'needs_confirmation', 'queued', 'running', 'ready', 'failed']),
  preparationError: z.string().nullable(),
  reviewed: z.boolean(),
  localizedIsPublic: z.boolean(),
  isPublished: z.boolean(),
};
const history = <T extends z.ZodType>(content: T) => z.array(z.object({
  id: z.uuid(), locale: localeSchema, content, createdAt: z.string(),
}));
// Only shape-check reads; applying current input normalization could silently
// rewrite legacy public strings or reject a settings page with old data.
export const settingsDraftSchema = z.discriminatedUnion('section', [
  z.object({ ...common, section: z.literal('profile'), localized: z.record(localeSchema, profileLocal),
    shared: profileShared, preparedCandidate: profileLocal.nullable(), history: history(profileLocal) }),
  z.object({ ...common, section: z.literal('identity'), localized: z.record(localeSchema, identityLocal),
    shared: identityShared, preparedCandidate: identityLocal.nullable(), history: history(identityLocal) }),
]);

type State = z.infer<typeof settingsDraftSchema>;
export type SettingsDraft<S extends SettingsSection = SettingsSection> = Extract<State, { section: S }>;
export type SettingsLocalized = State['localized']['pt'];
export type SettingsShared = State['shared'];
export const actionSchema = z.enum(['status', 'save_source', 'promote', 'prepare', 'apply_candidate',
  'save_target', 'review', 'publish', 'save_shared']);
export type SettingsAction = z.infer<typeof actionSchema>;
export type SettingsInput = {
  locale?: z.infer<typeof localeSchema>;
  requestId?: string;
  replaceTarget?: boolean;
  content?: SettingsLocalized | SettingsShared | { localized: SettingsLocalized; shared?: SettingsShared };
};

export function validateSettingsInput(section: SettingsSection, action: SettingsAction, input: unknown): boolean {
  const localized = section === 'profile' ? profileLocalInput : identityLocalInput;
  const shared = section === 'profile' ? profileSharedInput : identitySharedInput;
  // Supplied shared fields may exactly match a grandfathered value. SQL checks
  // that equality and validates any actual change before storing it.
  const existingShared = section === 'profile' ? profileShared : identityShared;
  const schema = {
    status: z.undefined(),
    save_source: z.strictObject({ locale: localeSchema,
      content: z.strictObject({ localized, shared: existingShared.optional() }) }),
    promote: z.strictObject({ locale: localeSchema }),
    prepare: z.strictObject({ requestId: z.uuid().optional(), replaceTarget: z.boolean().optional() }).optional(),
    apply_candidate: z.strictObject({ requestId: z.uuid() }),
    save_target: z.strictObject({ locale: localeSchema, content: localized }),
    review: z.undefined(),
    publish: z.undefined(),
    save_shared: z.strictObject({ content: shared }),
  }[action];
  return schema.safeParse(input).success;
}
