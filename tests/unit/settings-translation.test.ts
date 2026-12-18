import { describe, expect, it } from 'vitest';
import { identityLocalInput, identitySharedInput, profileLocalInput, profileSharedInput } from '@/features/settings/draft-schema';
import { applyTranslationFields, toTranslationFields } from '@/features/translations/content-contracts';

describe('settings authoring', () => {
  it('normalizes author input and supports empty bios in both languages', () => {
    for (const title of ['  Perfil técnico ', '  Technical profile ']) {
      expect(profileLocalInput.parse({ title, bio: ' ' })).toEqual({ title: title.trim(), bio: '' });
    }
    expect(profileLocalInput.safeParse({ title: 'a'.repeat(101), bio: '' }).success).toBe(false);
    expect(profileLocalInput.safeParse({ title: 'A', bio: 'a'.repeat(3001) }).success).toBe(false);
    for (const slogan of ['', 'one\ntwo', 'a'.repeat(161)]) expect(identityLocalInput.safeParse({ slogan }).success).toBe(false);
  });
  it('accepts only section-specific shared data and keeps the browser label separate', () => {
    expect(identitySharedInput.parse({ site_title: ' Readline. ', browser_title: ' Notes. ', footer_text: '  Escrito por Bruno.  ', theme_line: '  IA  ' }))
      .toEqual({ site_title: 'Readline', browser_title: 'Notes.', footer_text: 'Escrito por Bruno.', theme_line: 'IA' });
    expect(identitySharedInput.safeParse({ site_title: 'a'.repeat(65), browser_title: 'b', footer_text: '', theme_line: '' }).success).toBe(false);
    expect(identitySharedInput.parse({ site_title: 'A', browser_title: 'B', footer_text: ' ', theme_line: '' }).footer_text).toBe('');
    for (const footer_text of ['a'.repeat(161), 'line\nbreak']) expect(identitySharedInput.safeParse({ site_title: 'A', browser_title: 'B', footer_text, theme_line: '' }).success).toBe(false);
    const links = { github_url: 'https://github.com/fixture', linkedin_url: 'https://www.linkedin.com/in/fixture/' };
    expect(profileSharedInput.parse(links)).toEqual(links);
    expect(profileSharedInput.safeParse({ ...links, bio: 'Not a link' }).success).toBe(false);
    expect(profileSharedInput.safeParse({ ...links, github_url: 'https://github.com.evil.test/a' }).success).toBe(false);
  });
  it('sends only localized fields to the structured adapter', () => {
    const fields = toTranslationFields('profile', { title: 'Profile', bio: '' });
    expect(fields).toEqual([{ path: 'title', text: 'Profile' }, { path: 'bio', text: '' }]);
    expect(applyTranslationFields('profile', { title: 'Profile', bio: '' },
      [{ path: 'title', text: 'Perfil' }, { path: 'bio', text: '' }])).toEqual({ title: 'Perfil', bio: '' });
    expect(toTranslationFields('identity', { slogan: 'Engenharia' })).toEqual([{ path: 'slogan', text: 'Engenharia' }]);
    expect(() => toTranslationFields('identity', { slogan: 'Engenharia', browser_title: 'No' } as never)).toThrow();
  });
});
