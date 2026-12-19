/**
 * "Continue on phone": a link to the web reader that opens the same article at the same
 * place. The article address goes in the query (`?url=`, the share handler's parameter);
 * the place goes in the hash, so it never reaches a server:
 *
 *   <web base>?url=<source URL>#at=<percent>&q=<six words joined with +>[&w=<index>]
 *
 * `at` is where the place sits in the whole token list (one decimal, a fallback only);
 * `q` is six normalised words from the current word on (formulas, citations and figures
 * skipped: they differ most between extractions); `w` is the current word's index inside
 * `q`, present only near the end, where words before it fill the six.
 *
 * The web reader finds the place again by those words (resolvePlace), because its own
 * extraction of the fetched page differs a little from the extension's live-DOM one.
 */
import { isPrivateHost } from '../web/fetch/fetch-url';
import { TokenFlag, type NovaDocument, type Token } from './types';

/** Set by scripts/build.mjs (env NOVA_WEB_URL); the default web reader otherwise */
declare const __NOVA_WEB_URL__: string | undefined;
export const DEFAULT_WEB_URL = 'https://reader.nova-projects.cc/';
export const NOVA_WEB_URL: string =
  typeof __NOVA_WEB_URL__ === 'string' && __NOVA_WEB_URL__ ? __NOVA_WEB_URL__ : DEFAULT_WEB_URL;

export const PLACE_WORDS = 6;
/** A close match needs this many of the six words, in order */
export const CLOSE_MIN_MATCHED = 4;
/** The close match looks within this fraction of the text around `at` first */
export const NEAR_WINDOW = 0.1;

export const NO_URL_REASON = "Pasted text and local files have no web address, so your phone can't open them.";
export const PRIVATE_URL_REASON = "Your phone can't open this address.";

const EDGE_PUNCT = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;
const SKIP_FLAGS = TokenFlag.Math | TokenFlag.Citation | TokenFlag.InspectableMedia;

/** NFKC, lower case, punctuation and symbols trimmed at the edges ('' when nothing is left) */
export function normalizeWord(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(EDGE_PUNCT, '');
}

/** The word a token contributes to matching, or '' for tokens that are skipped */
function tokenWord(tok: Token): string {
  if (tok.flags & SKIP_FLAGS) return '';
  return normalizeWord(tok.raw);
}

export interface DocWord {
  word: string;
  token: number;
}

/** Every matchable word of the document, with its token index */
export function docWords(doc: NovaDocument): DocWord[] {
  const out: DocWord[] = [];
  for (let i = 0; i < doc.tokens.length; i++) {
    const w = tokenWord(doc.tokens[i]);
    if (w) out.push({ word: w, token: i });
  }
  return out;
}

const TRACKING_PARAMS = new Set(['fbclid', 'gclid']);

/** The source address without its #fragment and tracking parameters (utm_*, fbclid, gclid) */
export function cleanSourceUrl(url: string): string {
  const u = new URL(url);
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    const k = key.toLowerCase();
    if (k.startsWith('utm_') || TRACKING_PARAMS.has(k)) u.searchParams.delete(key);
  }
  return u.href;
}

export type ContinueAvailability =
  | { ok: true; url: string }
  | { ok: false; kind: 'no-url' | 'unreachable'; reason: string };

/** Whether a phone could open this document's address itself */
export function continueAvailability(doc: Pick<NovaDocument, 'meta'> | null | undefined): ContinueAvailability {
  const raw = doc?.meta.url?.trim();
  if (!raw) return { ok: false, kind: 'no-url', reason: NO_URL_REASON };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, kind: 'no-url', reason: NO_URL_REASON };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, kind: 'unreachable', reason: PRIVATE_URL_REASON };
  }
  if (isPrivateHost(u.href)) return { ok: false, kind: 'unreachable', reason: PRIVATE_URL_REASON };
  return { ok: true, url: cleanSourceUrl(u.href) };
}

export interface PlaceWords {
  q: string[];
  /** Index of the current word inside q (0 unless fewer than six words follow it) */
  w: number;
  /** Token index of the current word (the first matchable one at or after the place) */
  token: number;
}

/** Six words from the word at (or after) `index`; near the end, words before it fill the rest */
export function placeWords(doc: NovaDocument, index: number): PlaceWords {
  const n = doc.tokens.length;
  const start = Math.max(0, Math.min(n - 1, index));
  const after: DocWord[] = [];
  for (let i = start; i < n && after.length < PLACE_WORDS; i++) {
    const w = tokenWord(doc.tokens[i]);
    if (w) after.push({ word: w, token: i });
  }
  const before: DocWord[] = [];
  for (let i = start - 1; i >= 0 && after.length + before.length < PLACE_WORDS; i--) {
    const w = tokenWord(doc.tokens[i]);
    if (w) before.unshift({ word: w, token: i });
  }
  const words = [...before, ...after];
  return {
    q: words.map((x) => x.word),
    w: after.length > 0 ? before.length : Math.max(0, before.length - 1),
    token: after[0]?.token ?? before[before.length - 1]?.token ?? start,
  };
}

/** Where `index` sits in the whole token list, as a percent with one decimal */
export function placePercent(doc: NovaDocument, index: number): number {
  const n = doc.tokens.length;
  if (n === 0) return 0;
  return Math.round((Math.max(0, Math.min(n - 1, index)) / n) * 1000) / 10;
}

export interface ContinuePlace {
  at: number;
  q: string[];
  w: number;
}

/** The hash part: `at=33.9&q=mapping+a+query&w=2` */
export function placeHash(place: ContinuePlace): string {
  let s = `at=${place.at.toFixed(1)}&q=${place.q.map(encodeURIComponent).join('+')}`;
  if (place.w > 0) s += `&w=${place.w}`;
  return s;
}

export interface ContinueLink {
  href: string;
  /** For display: no scheme, the article address decoded, the hash cut after `at` */
  short: string;
  place: ContinuePlace;
  /** Token index of the current word */
  token: number;
}

export function buildContinueLink(base: string, sourceUrl: string, doc: NovaDocument, index: number): ContinueLink {
  const words = placeWords(doc, index);
  const place: ContinuePlace = { at: placePercent(doc, words.token), q: words.q, w: words.w };
  const u = new URL(base);
  u.hash = '';
  u.searchParams.set('url', sourceUrl);
  const href = `${u.href}#${placeHash(place)}`;
  const noScheme = (s: string) => s.replace(/^https?:\/\//i, '');
  const baseShort = noScheme(new URL(base).origin + new URL(base).pathname);
  const short = `${baseShort}?url=${noScheme(sourceUrl).replace(/\/$/, '')}#at=${place.at.toFixed(1)}`;
  return { href, short, place, token: words.token };
}

// ---- The web reader's side: reading the place and finding it again ----

/** The place in a `#…` hash (with or without other keys like doc=), or null */
export function parsePlaceHash(hash: string): ContinuePlace | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const atRaw = params.get('at');
  const qRaw = params.get('q');
  if (atRaw === null && qRaw === null) return null;
  const at = Number(atRaw);
  const q = (qRaw ?? '')
    .split(/\s+/)
    .map(normalizeWord)
    .filter(Boolean)
    .slice(0, PLACE_WORDS * 2);
  const wNum = Number(params.get('w') ?? 0);
  if (!Number.isFinite(at) && q.length === 0) return null;
  return {
    at: Number.isFinite(at) ? Math.max(0, Math.min(100, at)) : 0,
    q,
    w: Number.isInteger(wNum) && wNum > 0 && wNum < q.length ? wNum : 0,
  };
}

/** The hash without the place keys (at, q, w), '' when nothing else was there */
export function hashWithoutPlace(hash: string): string {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('at') && !params.has('q') && !params.has('w')) return hash;
  params.delete('at');
  params.delete('q');
  params.delete('w');
  const rest = params.toString();
  return rest ? `#${rest}` : '';
}

export interface ResolvedPlace {
  /** The token to land on */
  token: number;
  /** Last token of the matched words (for the landing flash) */
  endToken: number;
  how: 'exact' | 'close' | 'fallback';
}

/** Length of the longest common subsequence of two short word lists */
function lcs(a: readonly string[], b: readonly string[]): number {
  const prev = new Array<number>(b.length + 1).fill(0);
  const cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/**
 * Finds the place in this document: the six words exactly (nearest `at` when they occur
 * more than once); else the closest six-word window with at least four of them in order
 * (within ±10 % of `at` first, then anywhere); else the token at `at` %, snapped back to
 * its sentence start.
 */
export function resolvePlace(doc: NovaDocument, place: ContinuePlace): ResolvedPlace {
  const nTok = doc.tokens.length;
  const target = Math.round((place.at / 100) * nTok);
  const q = place.q;
  const w = Math.min(place.w, Math.max(0, q.length - 1));
  if (q.length > 0 && nTok > 0) {
    const words = docWords(doc);
    const n = q.length;
    const landing = (i: number): ResolvedPlace => ({
      token: words[Math.min(i + w, words.length - 1)].token,
      endToken: words[Math.min(i + n - 1, words.length - 1)].token,
      how: 'exact',
    });
    const dist = (i: number) => Math.abs(words[Math.min(i + w, words.length - 1)].token - target);

    // Exact
    let best = -1;
    for (let i = 0; i + n <= words.length; i++) {
      let all = true;
      for (let k = 0; k < n; k++) {
        if (words[i + k].word !== q[k]) {
          all = false;
          break;
        }
      }
      if (all && (best < 0 || dist(i) < dist(best))) best = i;
    }
    if (best >= 0) return landing(best);

    // Close: a sliding window scored by words matched in order
    const need = Math.min(n, Math.max(1, Math.ceil((n * CLOSE_MIN_MATCHED) / PLACE_WORDS)));
    const near = Math.round(nTok * NEAR_WINDOW);
    const search = (lo: number, hi: number): number => {
      let bestI = -1;
      let bestScore = 0;
      for (let i = 0; i + Math.min(n, words.length) <= words.length; i++) {
        const t = words[i].token;
        if (t < lo || t > hi) continue;
        const score = lcs(q, words.slice(i, i + n).map((x) => x.word));
        if (score < need) continue;
        if (score > bestScore || (score === bestScore && dist(i) < dist(bestI))) {
          bestScore = score;
          bestI = i;
        }
      }
      return bestI;
    };
    let close = search(target - near, target + near);
    if (close < 0) close = search(-Infinity, Infinity);
    if (close >= 0) return { ...landing(close), how: 'close' };
  }

  // Fallback: the token at `at` %, at the start of its sentence
  const idx = Math.max(0, Math.min(nTok - 1, target));
  const sentence = doc.tokens[idx]?.sentenceId;
  const start = sentence !== undefined ? doc.sentenceStarts[sentence] ?? idx : idx;
  return { token: Math.max(0, start), endToken: Math.max(0, idx), how: 'fallback' };
}

/** "Opened near 34 %; the exact line wasn't found." */
export function fallbackNotice(place: ContinuePlace): string {
  return `Opened near ${Math.round(place.at)} %; the exact line wasn't found.`;
}
