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

/** Cost of breaking at each kind of point: lower is better. */
const BREAK_COST = { hyphen: 0, morpheme: 4, syllableVCCV: 12, syllableVCV: 24 } as const;

/**
 * Points (UTF-16 offsets into `word`) where a break may go, with a cost: after an existing
 * hyphen or slash, at a common prefix/suffix, then at syllable-like points (VC|CV before V|CV).
 */
export function breakPoints(word: string): Map<number, number> {
  const letters: number[] = [];
  for (let i = 0; i < word.length; i++) if (LETTER.test(word[i])) letters.push(i);
  const out = new Map<number, number>();
  if (letters.length < MIN_PIECE_LETTERS * 2) return out;
  const first = letters[0];
  const last = letters[letters.length - 1];
  const core = word.slice(first, last + 1).toLowerCase();
  const lettersBefore = (pos: number) => letters.filter((i) => i < pos).length;
  const ok = (pos: number) =>
    lettersBefore(pos) >= MIN_PIECE_LETTERS && letters.length - lettersBefore(pos) >= MIN_PIECE_LETTERS;
  const add = (pos: number, cost: number) => {
    if (!ok(pos)) return;
    const prev = out.get(pos);
    if (prev === undefined || cost < prev) out.set(pos, cost);
  };

  for (let i = 0; i < word.length; i++) {
    if (word[i] === '-' || word[i] === '/') add(i + 1, BREAK_COST.hyphen);
  }
  for (const p of PREFIXES) {
    if (core.startsWith(p) && core.length - p.length >= MIN_PIECE_LETTERS && VOWEL.test(core.slice(p.length))) {
      add(first + p.length, BREAK_COST.morpheme);
    }
  }
  for (const s of SUFFIXES) {
    if (core.endsWith(s) && core.length - s.length >= MIN_PIECE_LETTERS) {
      add(first + core.length - s.length, BREAK_COST.morpheme);
    }
  }
  for (let k = 1; k + 1 < core.length; k++) {
    const a = core[k - 1];
    const b = core[k];
    const c = core[k + 1];
    if (!LETTER.test(a) || !LETTER.test(b) || !LETTER.test(c)) continue;
    if (!VOWEL.test(b) && !VOWEL.test(a) && VOWEL.test(c) && k >= 2 && VOWEL.test(core[k - 2])) {
      // ..V C | C V..  (common digraphs stay together)
      if (!/^(ch|ph|sh|th|wh|ck|qu|gh)$/.test(a + b)) add(first + k, BREAK_COST.syllableVCCV);
    } else if (VOWEL.test(a) && !VOWEL.test(b) && VOWEL.test(c)) {
      add(first + k, BREAK_COST.syllableVCV); // ..V | C V..
    }
  }
  return out;
}

/** Break positions, in order. */
export function breakCandidates(word: string): number[] {
  return [...breakPoints(word).keys()].sort((x, y) => x - y);
}

/**
 * Split into pieces that each `fits` (given the piece text including its trailing hyphen),
 * choosing the fewest pieces and, among those, the cheapest break points (hyphens and morphemes
 * before syllables). When no split fits, pieces are as long as possible so the word still
 * progresses. Leading/trailing punctuation stays with the first/last piece.
 */
export function splitWord(word: string, fits: (piece: string) => boolean): string[] {
  if (fits(word)) return [word];
  const points = breakPoints(word);
  if (points.size === 0) return [word];
  const pos = [0, ...[...points.keys()].sort((x, y) => x - y), word.length];
  const n = pos.length;
  const piece = (i: number, j: number) => {
    const t = word.slice(pos[i], pos[j]);
    return j === n - 1 ? t : withHyphen(t);
  };
  // best[j]: cheapest way to cover word[0, pos[j]) with fitting pieces
  const INF = Number.POSITIVE_INFINITY;
  const best: number[] = new Array(n).fill(INF);
  const from: number[] = new Array(n).fill(-1);
  best[0] = 0;
  for (let j = 1; j < n; j++) {
    for (let i = 0; i < j; i++) {
      if (best[i] === INF || !fits(piece(i, j))) continue;
      const cost = best[i] + 1000 + (j === n - 1 ? 0 : points.get(pos[j]) ?? 0);
      if (cost < best[j]) {
        best[j] = cost;
        from[j] = i;
      }
    }
  }
  if (best[n - 1] === INF) {
    // Nothing fits everywhere: greedy, longest legal pieces
    const pieces: string[] = [];
    let i = 0;
    while (i < n - 1) {
      let j = i + 1;
      while (j + 1 < n && fits(piece(i, j + 1))) j++;
      pieces.push(piece(i, j));
      i = j;
    }
    return pieces;
  }
  const pieces: string[] = [];
  for (let j = n - 1; j > 0; j = from[j]) pieces.unshift(piece(from[j], j));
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
