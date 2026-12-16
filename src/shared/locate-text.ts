/**
 * Finds where a passage from the original page (a selection, or the word under a
 * right click) starts in an extracted document. Used to open the reader "at the
 * selection". Matching folds case, quotes, dashes and whitespace; when the passage
 * occurs more than once, the surrounding text picks the occurrence.
 */
import { buildTokenText } from '../search/search-index';
import { foldText, foldWithMap, type FoldedText } from '../search/fold';
import type { NovaDocument } from './types';

export interface LocateQuery {
  text: string;
  /** Page text just before the passage (any length; the last ~60 characters are used) */
  before?: string;
  /** Page text just after it */
  after?: string;
}

const CONTEXT = 60;
const cache = new WeakMap<NovaDocument, { text: Int32Array; folded: FoldedText }>();

function docText(doc: NovaDocument) {
  let entry = cache.get(doc);
  if (!entry) {
    const tt = buildTokenText(doc);
    entry = { text: tt.tokenAt, folded: foldWithMap(tt.text) };
    cache.set(doc, entry);
  }
  return entry;
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function occurrences(hay: string, needle: string): number[] {
  const out: number[] = [];
  for (let at = hay.indexOf(needle); at !== -1 && out.length < 500; at = hay.indexOf(needle, at + 1)) out.push(at);
  return out;
}

/** Token index where the passage starts, or null when it cannot be found */
export function locateTextInDoc(doc: NovaDocument, q: LocateQuery): number | null {
  const { text: tokenAt, folded } = docText(doc);
  const hay = folded.folded;
  let needle = foldText(q.text);
  if (!needle) return null;

  let hits = occurrences(hay, needle);
  if (hits.length === 0) {
    // Extraction can differ from the page in small ways: try the first few words
    const words = needle.split(' ');
    for (const n of [8, 5, 3]) {
      if (words.length <= n) continue;
      needle = words.slice(0, n).join(' ');
      hits = occurrences(hay, needle);
      if (hits.length) break;
    }
  }
  if (hits.length === 0) return null;

  let best = hits[0];
  if (hits.length > 1) {
    const before = foldText((q.before ?? '').slice(-CONTEXT));
    const after = foldText((q.after ?? '').slice(0, CONTEXT));
    let bestScore = -1;
    for (const at of hits) {
      const hayBefore = hay.slice(Math.max(0, at - CONTEXT - 1), at).trimEnd();
      const hayAfter = hay.slice(at + needle.length, at + needle.length + CONTEXT + 1).trimStart();
      const score = commonSuffix(hayBefore, before) + commonPrefix(hayAfter, after);
      if (score > bestScore) {
        bestScore = score;
        best = at;
      }
    }
  }
  return tokenAt[folded.origAt[best]];
}
