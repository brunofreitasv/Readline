import 'server-only';

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';

const markdownTree = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSanitize, {
  ...defaultSchema,
  attributes: { ...defaultSchema.attributes, a: [...(defaultSchema.attributes?.a ?? []), ['rel', 'nofollow', 'noopener', 'noreferrer']] },
  protocols: { ...defaultSchema.protocols, href: ['http', 'https', 'mailto'] },
});
const processor = markdownTree().use(rehypeStringify);

export async function renderMarkdown(markdown: string): Promise<string> {
  if (markdown.length > 100000) throw new Error('INPUT_TOO_LARGE');
  return String(await processor.process(markdown));
}

type VisibleNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { alt?: string };
  children?: VisibleNode[];
};

const blockTags = new Set(['p', 'blockquote', 'br', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'li', 'ol', 'pre', 'table', 'td', 'th', 'tr', 'ul']);

function textBlocks(node: VisibleNode): string {
  if (node.type === 'text') return (node.value ?? '').replace(/[\r\n]/g, ' ');
  if (node.type === 'element' && node.tagName === 'img') return node.properties?.alt ?? '';
  if (node.tagName === 'pre') {
    const code = node.children?.flatMap(child => child.children ?? []).map(child => child.value ?? '').join('') ?? '';
    // Preserve whitespace inside a rendered code block.
    const normalizedCode = JSON.stringify(code).replace(/ /g, '\u00a0');
    return '\n' + normalizedCode + '\n';
  }
  const value = node.children?.map(textBlocks).join('') ?? '';
  return node.tagName && blockTags.has(node.tagName) ? '\n' + value + '\n' : value;
}

export async function visibleText(title: string, body: string): Promise<string> {
  if (body.length > 100000) throw new Error('INPUT_TOO_LARGE');
  const root = await markdownTree.run(markdownTree.parse(body));
  const text = textBlocks(root).split('\n').map(block => block.replace(/[ \t\r\f]+/g, ' ').trim()).filter(Boolean).join('\n');
  return title.replace(/\s+/gu, ' ').trim() + '\n\n' + text;
}
