import { describe, expect, it } from 'vitest';
import { protectTranslationText, restoreTranslationText } from '@/features/translations/integrity';

describe('article preparation', () => {
  it('protects identifiers and numbers in headings and prose', () => {
    const protectedText = protectTranslationText('Call getUser() 42 times via GET /api/users.');
    expect(protectedText.text).not.toMatch(/getUser|42|GET|\/api\/users/);
    expect(restoreTranslationText(protectedText.text.replace('Call', 'Chame'), protectedText))
      .toBe('Chame getUser() 42 times via GET /api/users.');
  });
  it('rejects structural changes even if there are no protected tokens', () => {
    const protectedText = protectTranslationText('# Heading\n\n- Item');
    expect(() => restoreTranslationText('Heading\n\nItem', protectedText)).toThrow('TRANSLATION_INTEGRITY');
  });
});
