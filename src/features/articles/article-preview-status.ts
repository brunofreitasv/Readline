export function publicationPreviewStatus(key: string, body: string, rendered: { key: string; body: string; failed: boolean } | null) {
  if (!rendered || rendered.key !== key || rendered.body !== body) return 'loading';
  return rendered.failed ? 'error' : 'ready';
}
