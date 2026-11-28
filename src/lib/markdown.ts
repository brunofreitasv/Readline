import 'server-only';

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSanitize, {
  ...defaultSchema,
  attributes: { ...defaultSchema.attributes, a: [...(defaultSchema.attributes?.a ?? []), ['rel', 'nofollow', 'noopener', 'noreferrer']] },
  protocols: { ...defaultSchema.protocols, href: ['http', 'https', 'mailto'] },
}).use(rehypeStringify);

export async function renderMarkdown(markdown: string): Promise<string> {
  if (markdown.length > 100000) throw new Error('INPUT_TOO_LARGE');
  return String(await processor.process(markdown));
}
