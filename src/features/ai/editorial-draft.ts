import { REVIEW_LIMITS } from './contracts';

type Suggestion = { id: string; quote: string; suggestion: string };
export type EditorialDraftHunk = { id: string; start: number; before: string; after: string };
export type EditorialDraftPlan = { body: string; hunks: EditorialDraftHunk[]; deferredIds: string[] };

type Patch = EditorialDraftHunk & { quoteStart: number; quoteEnd: number };

function minimalPatch(body: string, edit: Suggestion): Patch | null {
  const quoteStart = body.indexOf(edit.quote);
  if (!edit.quote || quoteStart < 0 || body.indexOf(edit.quote, quoteStart + 1) >= 0 || edit.quote === edit.suggestion) return null;

  const original = [...edit.quote];
  const replacement = [...edit.suggestion];
  let first = 0;
  let beforeEnd = original.length;
  let afterEnd = replacement.length;
  while (first < beforeEnd && first < afterEnd && original[first] === replacement[first]) first++;
  while (beforeEnd > first && afterEnd > first && original[beforeEnd - 1] === replacement[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  return {
    id: edit.id,
    start: quoteStart + original.slice(0, first).join('').length,
    quoteStart,
    quoteEnd: quoteStart + edit.quote.length,
    before: original.slice(first, beforeEnd).join(''),
    after: replacement.slice(first, afterEnd).join(''),
  };
}

function sortedByStart<T extends EditorialDraftHunk>(spans: readonly T[]): T[] {
  return [...spans].sort((a, b) => a.start - b.start || a.before.length - b.before.length);
}

function conflict(a: EditorialDraftHunk, b: EditorialDraftHunk): boolean {
  // Two inserts at the same boundary disagree; an insert at the edge of a
  // replacement is allowed, but one inside that replacement would be lost.
  if (!a.before.length && !b.before.length) return a.start === b.start;
  return a.start < b.start + b.before.length && b.start < a.start + a.before.length;
}

function apply(body: string, hunks: readonly EditorialDraftHunk[], reverted: ReadonlySet<string>): string {
  let end = 0;
  let result = '';
  const seen = new Set<string>();
  for (const hunk of sortedByStart(hunks)) {
    const { start, before, after, id } = hunk;
    if (!Number.isSafeInteger(start) || start < end || start + before.length > body.length
      || body.slice(start, start + before.length) !== before || seen.has(id)) throw new Error('STALE_EDITORIAL_DRAFT');
    seen.add(id);
    result += body.slice(end, start) + (reverted.has(id) ? before : after);
    end = start + before.length;
  }
  return result + body.slice(end);
}

export function renderEditorialDraft(body: string, hunks: readonly EditorialDraftHunk[],
  revertedIds: ReadonlySet<string> | readonly string[] = []): string {
  const result = apply(body, hunks, new Set(revertedIds));
  if (result.length > REVIEW_LIMITS.characters) throw new Error('INPUT_TOO_LARGE');
  return result;
}

function protectedFragments(body: string): string {
  const codes: string[] = [];
  let cursor = 0;
  let opener: { index: number; marker: string } | undefined;
  // Group inline backtick runs by size without scanning the rest of a long
  // article again for every unmatched run.
  const inline = (text: string) => {
    const candidates = [...text.matchAll(/`+/gu)];
    const nextByLength = new Map<number, number>();
    const partners: number[] = [];
    for (let i = candidates.length - 1; i >= 0; i--) {
      const length = candidates[i][0].length;
      partners[i] = nextByLength.get(length) ?? -1;
      nextByLength.set(length, i);
    }
    for (let i = 0; i < candidates.length; i++) {
      const end = partners[i];
      if (end < 0) continue;
      codes.push(text.slice(candidates[i].index, candidates[end].index + candidates[end][0].length));
      i = end;
    }
  };
  for (const match of body.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gmu)) {
    const [line, marker, rest] = match;
    if (opener) {
      if (marker[0] === opener.marker[0] && marker.length >= opener.marker.length && !rest.trim()) {
        cursor = match.index + line.length;
        codes.push(body.slice(opener.index, cursor));
        opener = undefined;
      }
    } else if (marker[0] === '~' || !rest.includes('`')) {
      inline(body.slice(cursor, match.index));
      opener = { index: match.index, marker };
    }
  }
  if (opener) codes.push(body.slice(opener.index));
  else inline(body.slice(cursor));

  const urls = body.match(/(?:https?:\/\/|www\.)[^\s<>{}\[\]`]+/giu) ?? [];
  const numbers = body.match(/[+-]?\p{Nd}+(?:[.,:/-]\p{Nd}+)*%?/gu) ?? [];
  return JSON.stringify([codes, urls, numbers]);
}

export function planEditorialDraft(body: string, edits: readonly Suggestion[]): EditorialDraftPlan {
  const deferred = new Set<string>();
  const candidates = edits.flatMap(edit => {
    const candidate = minimalPatch(body, edit);
    if (!candidate) deferred.add(edit.id);
    return candidate ? [candidate] : [];
  }).sort((a, b) => a.before.length - b.before.length || a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const protectedBefore = protectedFragments(body);
  const accepted: Patch[] = [];
  const seenIds = new Set<string>();
  let possibleGrowth = 0;
  for (const candidate of candidates) {
    if (seenIds.has(candidate.id)) {
      deferred.add(candidate.id);
      continue;
    }
    seenIds.add(candidate.id);
    if (accepted.some(edit => edit.start === candidate.start && edit.before === candidate.before && edit.after === candidate.after)) continue;
    // Bound every possible revert combination, not only the all-applied draft:
    // reverting a deletion must not make another hunk impossible to keep.
    const growth = Math.max(0, candidate.after.length - candidate.before.length);
    if (body.length + possibleGrowth + growth > REVIEW_LIMITS.characters
      || accepted.some(other => conflict(other, candidate))
      || protectedFragments(apply(body, [candidate], new Set())) !== protectedBefore
      || protectedFragments(apply(body, [...accepted, candidate], new Set())) !== protectedBefore) {
      deferred.add(candidate.id);
      continue;
    }
    possibleGrowth += growth;
    accepted.push(candidate);
  }

  const groups: Array<{ start: number; end: number; edits: Patch[] }> = [];
  for (const candidate of accepted.sort((a, b) => a.quoteStart - b.quoteStart || a.quoteEnd - b.quoteEnd)) {
    const last = groups.at(-1);
    if (last && candidate.quoteStart < last.end) {
      last.end = Math.max(last.end, candidate.quoteEnd);
      last.edits.push(candidate);
    } else groups.push({ start: candidate.quoteStart, end: candidate.quoteEnd, edits: [candidate] });
  }
  const hunks = groups.map(({ start, end, edits }): EditorialDraftHunk => {
    const before = body.slice(start, end);
    const changes = edits.map(edit => ({ ...edit, start: edit.start - start }));
    return {
      id: edits.map(edit => edit.id).sort().join(':'),
      start,
      before,
      after: apply(before, changes, new Set()),
    };
  });
  return { body: renderEditorialDraft(body, hunks), hunks, deferredIds: [...deferred].sort() };
}
