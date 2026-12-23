import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';

export const markdownTree = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSanitize, {
  ...defaultSchema,
  attributes: { ...defaultSchema.attributes, a: [...(defaultSchema.attributes?.a ?? []), ['rel', 'nofollow', 'noopener', 'noreferrer']] },
  protocols: { ...defaultSchema.protocols, href: ['http', 'https', 'mailto'] },
});
const processor = markdownTree().use(rehypeStringify);

export function renderMarkdownHtml(markdown: string): string {
  if (markdown.length > 100000) throw new Error('INPUT_TOO_LARGE');
  return String(processor.processSync(markdown));
}
