import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root, RootContent } from 'mdast';
import type { Revision } from '@/features/articles/types';

export class TranslationError extends Error {
  constructor(readonly code: string) { super(code); }
}

export function isTranslationCurrent(en: Revision, currentPtId: string): boolean {
  return en.locale === 'en' && en.sourcePtRevisionId === currentPtId;
}

type Range = { start: number; end: number };
type ProtectedText = { text: string; tokens: string[]; signature: string };
const markdown = unified().use(remarkParse).use(remarkGfm);
const tokenPattern = /ZXQ\d+QXZ/g;

function labelEnd(source: string): number {
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === '[') depth += 1;
    else if (source[index] === ']' && --depth === 0) return index;
  }
  return -1;
}

function destinationRange(raw: string): Range | null {
  const closing = labelEnd(raw);
  if (closing < 0 || raw[closing + 1] !== '(') return null;
  const start = closing + 2 + (raw.slice(closing + 2).match(/^\s*/)?.[0].length ?? 0);
  let depth = 0;
  const angled = raw[start] === '<';
  for (let end = start; end < raw.length; end += 1) {
    const char = raw[end];
    if (char === '\\') { end += 1; continue; }
    if (angled) {
      if (char === '>') return { start, end: end + 1 };
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')') {
      if (depth === 0) return { start, end };
      depth -= 1;
    } else if (/\s/.test(char) && depth === 0) return { start, end };
  }
  return null;
}

function markdownParts(input: string) {
  const ranges: Range[] = [];
  const signature: unknown[] = [];
  function visit(node: Root | RootContent) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      if (node.type === 'code' || node.type === 'inlineCode') {
        ranges.push({ start, end });
        signature.push([node.type, node.value, input.slice(start, end)]);
        return;
      }
      if (node.type === 'definition' || node.type === 'linkReference' || node.type === 'imageReference') {
        ranges.push({ start, end });
        signature.push([node.type, input.slice(start, end)]);
        return;
      }
      if (node.type === 'link' || node.type === 'image') {
        const raw = input.slice(start, end);
        const destination = destinationRange(raw);
        signature.push([node.type, node.url, node.title ?? null]);
        if (destination) ranges.push({ start: start + destination.start, end: start + destination.end });
        else { ranges.push({ start, end }); return; }
      }
    }
    if ('children' in node) node.children.forEach(visit);
  }
  visit(markdown.parse(input));
  return { ranges: ranges.sort((a, b) => a.start - b.start), signature: JSON.stringify(signature) };
}

export function protectTranslationText(input: string): ProtectedText {
  if (input.match(tokenPattern)) throw new TranslationError('TRANSLATION_INTEGRITY');
  const { ranges, signature } = markdownParts(input);
  const tokens: string[] = [];
  let cursor = 0;
  const chunks: string[] = [];
  for (const { start, end } of ranges) {
    chunks.push(input.slice(cursor, start), `ZXQ${tokens.length}QXZ`);
    tokens.push(input.slice(start, end));
    cursor = end;
  }
  chunks.push(input.slice(cursor));
  return { text: chunks.join(''), tokens, signature };
}

export function restoreTranslationText(translated: string, protectedText: ProtectedText): string {
  const expected = protectedText.text.match(tokenPattern) ?? [];
  const actual = translated.match(tokenPattern) ?? [];
  if (actual.length !== expected.length || actual.some((token, index) => token !== expected[index])) {
    throw new TranslationError('TRANSLATION_INTEGRITY');
  }
  const result = translated.replace(/ZXQ(\d+)QXZ/g, (_token, index: string) => protectedText.tokens[Number(index)]);
  if (markdownParts(result).signature !== protectedText.signature) throw new TranslationError('TRANSLATION_INTEGRITY');
  return result;
}

