export type EditorStage = 'save' | 'prepare' | 'apply' | 'review' | 'publish';
const order: readonly EditorStage[] = ['save', 'prepare', 'apply', 'review', 'publish'];
export function editorStage(available: Partial<Record<EditorStage, boolean>>, blocked = false): EditorStage | null {
  return blocked ? null : order.find((stage) => available[stage]) ?? null;
}
export function nextEditorTab<T extends string>(ids: readonly T[], current: T, key: string): T | null {
  const index = ids.indexOf(current);
  if (index === -1 || ids.length === 0) return null;
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  if (key === 'ArrowLeft') return ids[(index + ids.length - 1) % ids.length];
  if (key === 'ArrowRight') return ids[(index + 1) % ids.length];
  return null;
}
export function settingsBufferLocks({ sourceDirty, sharedDirty, targetDirty }: {
  sourceDirty: boolean; sharedDirty: boolean; targetDirty: boolean;
}) {
  return { original: targetDirty, target: sourceDirty || sharedDirty };
}
