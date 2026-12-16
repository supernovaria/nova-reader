/**
 * Long words in RSVP: shrink a little if that is enough, otherwise show the word as successive
 * pieces broken at sensible points, each but the last ending in a hyphen.
 */

import { computeOrp } from '../../ingestion/tokenizer';

/** Pieces shorter than this (in letters) are never produced. */
export const MIN_PIECE_LETTERS = 3;

const PREFIXES = [
  'counter', 'electro', 'contra', 'extra', 'hyper', 'infra', 'inter', 'intra', 'micro', 'multi',
  'neuro', 'over', 'photo', 'post', 'pseudo', 'semi', 'super', 'supra', 'trans', 'ultra', 'under',
  'anti', 'auto', 'mis', 'non', 'out', 'pre', 'sub', 'dis', 'un', 're',
];
const SUFFIXES = [
  'ization', 'isation', 'ically', 'ations', 'ation', 'ments', 'ment', 'ness', 'ities', 'ity', 'ally',
  'ible', 'able', 'tions', 'tion', 'sions', 'sion', 'ists', 'ism', 'ist', 'ized', 'izes', 'ize',
  'ising', 'izing', 'ing', 'ful', 'less', 'ship', 'hood', 'wise', 'ward', 'ous',
];

const VOWEL = /[aeiouyäöüàáâèéêìíîòóôùúû]/i;
const LETTER = /\p{L}/u;

/** Positions (UTF-16 offsets into `word`) where a break may go, best first within each class. */
export function breakCandidates(word: string): number[] {
  const letters: number[] = [];
  for (let i = 0; i < word.length; i++) if (LETTER.test(word[i])) letters.push(i);
  if (letters.length < MIN_PIECE_LETTERS * 2) return [];
  const first = letters[0];
  const last = letters[letters.length - 1];
  const core = word.slice(first, last + 1).toLowerCase();
  const out = new Set<number>();
  const lettersBefore = (pos: number) => letters.filter((i) => i < pos).length;
  const ok = (pos: number) =>
    lettersBefore(pos) >= MIN_PIECE_LETTERS && letters.length - lettersBefore(pos) >= MIN_PIECE_LETTERS;

  // Existing hyphens and slashes: break after them
  for (let i = 0; i < word.length; i++) {
    if ((word[i] === '-' || word[i] === '/') && ok(i + 1)) out.add(i + 1);
  }
  // Prefixes and suffixes (morphemes)
  for (const p of PREFIXES) {
    if (core.startsWith(p) && core.length - p.length >= MIN_PIECE_LETTERS && VOWEL.test(core.slice(p.length))) {
      const pos = first + p.length;
      if (ok(pos)) out.add(pos);
    }
  }
  for (const s of SUFFIXES) {
    if (core.endsWith(s) && core.length - s.length >= MIN_PIECE_LETTERS) {
      const pos = first + core.length - s.length;
      if (ok(pos)) out.add(pos);
    }
  }
  // Syllable-like breaks: vowel, consonant | consonant, vowel  and  vowel | consonant, vowel
  for (let k = 1; k + 1 < core.length; k++) {
    const a = core[k - 1];
    const b = core[k];
    const c = core[k + 1];
    if (!LETTER.test(a) || !LETTER.test(b) || !LETTER.test(c)) continue;
    let pos = -1;
    if (!VOWEL.test(b) && !VOWEL.test(a) && VOWEL.test(c) && k >= 2 && VOWEL.test(core[k - 2])) {
      // ..V C | C V..  (but keep common digraphs together)
      if (!/^(ch|ph|sh|th|wh|ck|qu|gh)$/.test(a + b)) pos = k;
    } else if (VOWEL.test(a) && !VOWEL.test(b) && VOWEL.test(c)) {
      pos = k; // ..V | C V..
    }
    if (pos > 0 && ok(first + pos)) out.add(first + pos);
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * Greedy split: each piece is the longest that `fits` (given the piece text including its
 * trailing hyphen), breaking only at candidates. When nothing fits, the shortest legal piece is
 * taken so the word still progresses. Leading/trailing punctuation stays with the first/last piece.
 */
export function splitWord(word: string, fits: (piece: string) => boolean): string[] {
  if (fits(word)) return [word];
  const cands = breakCandidates(word);
  if (cands.length === 0) return [word];
  const pieces: string[] = [];
  let start = 0;
  while (start < word.length) {
    const rest = word.slice(start);
    if (fits(rest)) {
      pieces.push(rest);
      break;
    }
    const options = cands.filter((p) => p > start);
    if (options.length === 0) {
      pieces.push(rest);
      break;
    }
    let chosen = options[0];
    for (const p of options) {
      if (fits(withHyphen(word.slice(start, p)))) chosen = p;
      else break;
    }
    pieces.push(withHyphen(word.slice(start, chosen)));
    start = chosen;
  }
  return pieces;
}

/** Add a trailing hyphen unless the piece already ends in one (or a slash). */
export function withHyphen(piece: string): string {
  return /[-/]$/.test(piece) ? piece : `${piece}-`;
}

/** Share of the word's time for each piece, proportional to its letters (min one letter). */
export function pieceShares(pieces: readonly string[]): number[] {
  const counts = pieces.map((p) => Math.max(1, [...p].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length));
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((c) => c / total);
}

export interface LongWordPlan {
  /** Font scale for the word (1 = as set). */
  scale: number;
  /** One entry when not split. */
  pieces: string[];
}

/**
 * Decide how to show `word`: as is, shrunk to `minScale` at most, or split. `measure(text)`
 * returns the widths before and after the pivot letter (the pivot itself excluded) at scale 1,
 * `half` is the room on each side of the pivot.
 */
export function planLongWord(
  word: string,
  half: number,
  measure: (text: string) => { before: number; after: number },
  minScale: number,
  allowSplit: boolean,
): LongWordPlan {
  const need = (text: string) => {
    const m = measure(text);
    return Math.max(m.before, m.after);
  };
  const w = need(word);
  if (w <= half + 0.5) return { scale: 1, pieces: [word] };
  const scale = Math.max(minScale, Math.min(1, half / w));
  if (w * minScale <= half + 0.5) return { scale, pieces: [word] };
  if (!allowSplit) return { scale: minScale, pieces: [word] };
  const pieces = splitWord(word, (p) => need(p) <= half + 0.5);
  if (pieces.length === 1) return { scale: minScale, pieces };
  // A split piece that still overflows may use the same small shrink
  const worst = Math.max(...pieces.map(need));
  return { scale: worst <= half + 0.5 ? 1 : Math.max(minScale, half / worst), pieces };
}

/** Pivot (ORP) of a piece, as for any word. */
export function pieceOrp(piece: string): { orpOffset: number; orpLength: number } {
  return computeOrp(piece);
}
