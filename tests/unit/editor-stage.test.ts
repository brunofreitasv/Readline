import { describe, expect, it } from 'vitest';
import { editorStage, nextEditorTab, settingsBufferLocks } from '@/features/translations/editor-stage';
describe('editor action hierarchy', () => {
  it.each([
    [{ save: true, prepare: true, apply: true, review: true, publish: true }, 'save'],
    [{ prepare: true, review: true }, 'prepare'],
    [{ apply: true, review: true }, 'apply'],
    [{ review: true, publish: true }, 'review'],
    [{ publish: true }, 'publish'],
    [{}, null],
  ] as const)('chooses exactly one next action for %j', (available, expected) => {
    expect(editorStage(available)).toBe(expected);
  });
  it('suppresses primary actions while pending or confirming', () => {
    expect(editorStage({ save: true, publish: true }, true)).toBeNull();
  });
  it('navigates accessible tabs by keyboard, wrapping at the ends', () => {
    const ids = ['original', 'review', 'usage'] as const;
    expect(nextEditorTab(ids, 'original', 'ArrowLeft')).toBe('usage');
    expect(nextEditorTab(ids, 'usage', 'ArrowRight')).toBe('original');
    expect(nextEditorTab(ids, 'review', 'Home')).toBe('original');
    expect(nextEditorTab(ids, 'original', 'End')).toBe('usage');
    expect(nextEditorTab(ids, 'review', 'Tab')).toBeNull();
  });
});
describe('settings buffer safety across views', () => {
  it('prevents changing the source and target at the same time', () => {
    expect(settingsBufferLocks({ sourceDirty: false, sharedDirty: false, targetDirty: true })).toEqual({ original: true, target: false });
    expect(settingsBufferLocks({ sourceDirty: true, sharedDirty: false, targetDirty: false })).toEqual({ original: false, target: true });
    expect(settingsBufferLocks({ sourceDirty: false, sharedDirty: true, targetDirty: false })).toEqual({ original: false, target: true });
    expect(settingsBufferLocks({ sourceDirty: false, sharedDirty: false, targetDirty: false })).toEqual({ original: false, target: false });
  });
});
