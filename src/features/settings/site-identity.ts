import { z } from 'zod';

const identityText = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[\r\n]/.test(value), 'Não use quebras de linha.');

export const siteIdentityInput = z.object({
  site_title: z.string().trim().transform((value) => value.endsWith('.') ? value.slice(0, -1).trim() : value)
    .pipe(identityText(64)),
  browser_title: identityText(64),
  slogan_pt: identityText(160),
  slogan_en: identityText(160),
});

export type SiteIdentity = z.infer<typeof siteIdentityInput>;

export const defaultSiteIdentity: SiteIdentity = {
  site_title: 'readline',
  browser_title: 'Readline',
  slogan_pt: 'Engenharia na fronteira.',
  slogan_en: 'Engineering at the frontier.',
};
