/**
 * Text folding for search and text location: case, diacritics, ligatures,
 * quote and dash variants. Hyphens and dashes fold to a space, so "side-effect"
 * and "side effect" find each other. Runs of spaces collapse to one.
 */

const INVISIBLE_RE = /[­​-‍⁠﻿]/;
const SINGLE_QUOTE_RE = /[‘’‚‛′`´]/;
const DOUBLE_QUOTE_RE = /[“”„‟″«»]/;
const DASH_RE = /[-‐-―−]/;
const SPACE_RE = /\s/;
const MARKS_RE = /\p{M}+/gu;

/** Folds one character (a code point); may return '' or several characters */
export function foldChar(ch: string, caseSensitive = false): string {
  if (INVISIBLE_RE.test(ch)) return '';
  if (SPACE_RE.test(ch) || DASH_RE.test(ch)) return ' ';
  if (SINGLE_QUOTE_RE.test(ch)) return "'";
  if (DOUBLE_QUOTE_RE.test(ch)) return '"';
  if (ch.charCodeAt(0) < 0x80) return caseSensitive ? ch : ch.toLowerCase();
  let out = ch.normalize('NFKD').replace(MARKS_RE, '');
  if (!caseSensitive) out = out.toLowerCase();
  return out;
}

/** Folds a whole string, collapsing spaces and trimming the ends */
export function foldText(text: string, caseSensitive = false): string {
  let out = '';
  for (const ch of text) {
    const f = foldChar(ch, caseSensitive);
    for (const c of f) {
      if (c === ' ' && (out.length === 0 || out[out.length - 1] === ' ')) continue;
      out += c;
    }
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out;
}

/**
 * A folded string with a map back to the original: `origAt[i]` is the index in
 * `original` of the character that produced folded character i.
 */
export interface FoldedText {
  original: string;
  folded: string;
  origAt: Int32Array;
}

export function foldWithMap(original: string, caseSensitive = false): FoldedText {
  const chars: string[] = [];
  const map: number[] = [];
  let i = 0;
  for (const ch of original) {
    const f = foldChar(ch, caseSensitive);
    for (const c of f) {
      if (c === ' ' && (chars.length === 0 || chars[chars.length - 1] === ' ')) continue;
      chars.push(c);
      map.push(i);
    }
    i += ch.length;
  }
  return { original, folded: chars.join(''), origAt: Int32Array.from(map) };
}

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}
