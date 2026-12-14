import { describe, expect, it } from 'vitest';
import { defaultSiteIdentity, siteIdentityInput } from '@/features/settings/site-identity';

describe('site identity', () => {
  it('provides the current public defaults', () => {
    expect(defaultSiteIdentity).toEqual({
      site_title: 'readline', browser_title: 'Readline',
      slogan_pt: 'Engenharia na fronteira.', slogan_en: 'Engineering at the frontier.',
    });
  });

  it('trims values and removes one trailing wordmark period', () => {
    expect(siteIdentityInput.parse({
      site_title: '  Linha Editorial. ', browser_title: ' Notes ', slogan_pt: ' Slogan PT ', slogan_en: ' English. ',
    })).toEqual({ site_title: 'Linha Editorial', browser_title: 'Notes', slogan_pt: 'Slogan PT', slogan_en: 'English.' });
  });

  it('rejects blank, overlong, and multiline values', () => {
    expect(siteIdentityInput.safeParse({ ...defaultSiteIdentity, site_title: '   ' }).success).toBe(false);
    expect(siteIdentityInput.safeParse({ ...defaultSiteIdentity, browser_title: 'x'.repeat(65) }).success).toBe(false);
    expect(siteIdentityInput.safeParse({ ...defaultSiteIdentity, slogan_en: 'x'.repeat(161) }).success).toBe(false);
    expect(siteIdentityInput.safeParse({ ...defaultSiteIdentity, slogan_pt: 'linha\nquebrada' }).success).toBe(false);
  });
});
