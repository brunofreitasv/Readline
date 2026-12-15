import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root, RootContent } from 'mdast';
import type { Revision } from '@/features/articles/types';
import { oppositeLocale } from './direction';

export class TranslationError extends Error {
  constructor(readonly code: string) { super(code); }
}

export function isTranslationCurrent(target: Pick<Revision, 'locale' | 'articleId' | 'sourceRevisionId'>, original: Revision): boolean {
  return target.locale === oppositeLocale(original.locale) && target.articleId === original.articleId
    && original.sourceRevisionId === null && target.sourceRevisionId === original.id;
}

type Range = { start: number; end: number };
type ProtectedText = { text: string; tokens: string[]; signature: string; protectAllCaps: boolean };
const markdown = unified().use(remarkParse).use(remarkGfm);
const tokenPattern = /ZXQ\d+QXZ/g;
// Protect code-like identifiers, identifiers containing digits, technical paths,
// all-uppercase acronyms, and numeric/version literals in translatable prose.
const literals = /(?<![\p{L}\p{N}_])(?:[A-Za-z][\w-]*:\/\/[^\s<>]+|\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*|[A-Za-z][\w]*\(\)|[a-z]+[A-Z][\w]*|[A-Za-z0-9]+_[A-Za-z0-9_]+|[A-Z][A-Za-z]*\d+[\w]*|[A-Z]{2,}[A-Z0-9]*|\d+(?:[.,:/-]\d+)*%?)(?![\p{L}\p{N}_])/gu;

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

function markdownParts(input: string, protectAllCaps = true) {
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
    if (node.type === 'text' && start !== undefined && end !== undefined) {
      for (const match of input.slice(start, end).matchAll(literals)) {
        // For typed content, uppercase prose is not automatically an identifier.
        if (!protectAllCaps && /^[A-Z]{2,}$/.test(match[0])) continue;
        ranges.push({ start: start + match.index, end: start + match.index + match[0].length });
        signature.push(['literal', match[0]]);
      }
    } else {
      signature.push([node.type,
        node.type === 'heading' ? node.depth : node.type === 'list' ? [node.ordered, node.start] :
          node.type === 'listItem' ? node.checked : node.type === 'table' ? node.align : null]);
    }
    if ('children' in node) {
      node.children.forEach(visit);
      signature.push(['end', node.type]);
    }
  }
  visit(markdown.parse(input));
  return { ranges: ranges.sort((a, b) => a.start - b.start), signature: JSON.stringify(signature) };
}

export function protectTranslationText(input: string, additional?: RegExp, protectAllCaps = true): ProtectedText {
  if (input.match(tokenPattern)) throw new TranslationError('TRANSLATION_INTEGRITY');
  const { ranges, signature } = markdownParts(input, protectAllCaps);
  // Structured fields can also protect literal names, technical vocabulary
  // known by the subject, and line endings. Merge overlapping protections.
  if (additional) {
    for (const match of input.matchAll(additional)) ranges.push({ start: match.index, end: match.index + match[0].length });
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  }
  const tokens: string[] = [];
  let cursor = 0;
  const chunks: string[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    const { start } = ranges[index];
    let { end } = ranges[index];
    if (additional) while (index + 1 < ranges.length && ranges[index + 1].start < end) {
      index += 1;
      end = Math.max(end, ranges[index].end);
    }
    chunks.push(input.slice(cursor, start), `ZXQ${tokens.length}QXZ`);
    tokens.push(input.slice(start, end));
    cursor = end;
  }
  chunks.push(input.slice(cursor));
  return { text: chunks.join(''), tokens, signature, protectAllCaps };
}

export function restoreTranslationText(translated: string, protectedText: ProtectedText): string {
  const expected = protectedText.text.match(tokenPattern) ?? [];
  const actual = translated.match(tokenPattern) ?? [];
  if (actual.length !== expected.length || actual.some((token, index) => token !== expected[index])) {
    throw new TranslationError('TRANSLATION_INTEGRITY');
  }
  const result = translated.replace(/ZXQ(\d+)QXZ/g, (_token, index: string) => protectedText.tokens[Number(index)]);
  if (markdownParts(result, protectedText.protectAllCaps).signature !== protectedText.signature) throw new TranslationError('TRANSLATION_INTEGRITY');
  return result;
}


export function assertTranslationIntegrity(original: Pick<Revision,'title'|'body'>, target: Pick<Revision,'title'|'body'>): void {
  for (const field of ['title','body'] as const) {
    const source = protectTranslationText(original[field]);
    const translated = protectTranslationText(target[field]);
    if (source.signature !== translated.signature || source.tokens.length !== translated.tokens.length
      || source.tokens.some((token, index) => token !== translated.tokens[index])) {
      throw new TranslationError('TRANSLATION_INTEGRITY');
    }
  }
}
