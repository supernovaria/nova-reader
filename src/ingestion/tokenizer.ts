import { SHORT_UNITS, UNIT_PREFIX_LABELS } from '../shared/constants';
import { TokenFlag, type InlineSpan, type Token, type TokenFlagMask } from '../shared/types';

export interface GraphemeSegment {
  segment: string;
  index: number;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ALNUM_GRAPHEME_RE = /\p{L}|\p{N}/u;
const URL_LIKE_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const ABBREV_END_RE = /(?:^|[\s(\u00A0])(?:e\.g|i\.e|et\s+al|al|dr|mr|mrs|ms|prof|vs|etc|fig|figs|eq|eqs|sec|ch|chap|pp?|no|vol|st|jr|sr|inc|ltd|co|approx|cf|viz|ca)\.?$/i;
const NUMBER_ONLY_RE = /^[+\-±~≈<>]?[$€£¥]?\d+(?:[.,]\d+)*$/;
const LABEL_NUMBER_RE = /^\d+(?:\.\d+)*[a-z]?[.,;:!?)\]"'”’]*$/i;
const TRAILING_PUNCT_RE = /[.,;:!?)\]"'”’]+$/;
const SUP_CITATION_RE = /^(?:\[\d{1,4}(?:\s*[-–—,;/]\s*\d{1,4})*\]|\d{1,3}(?:\s*[-–—,]\s*\d{1,3})*)$/;

const FORMAT_BITS: readonly TokenFlagMask[] = [
  TokenFlag.Bold,
  TokenFlag.Italic,
  TokenFlag.Code,
  TokenFlag.Strike,
  TokenFlag.Sup,
  TokenFlag.Sub,
  TokenFlag.Math,
];

interface CharMeta {
  flags: TokenFlagMask;
  linkUrl: string | null;
  footnoteId: string | null;
}

interface RawTokenPiece {
  raw: string;
  display: string;
  strippedDisplay: string | null;
  continuation: '-' | '/' | null;
  flags: TokenFlagMask;
  linkUrl: string | null;
  footnoteId: string | null;
}

export function segmentGraphemes(text: string): GraphemeSegment[] {
  const result: GraphemeSegment[] = [];
  for (const item of graphemeSegmenter.segment(text)) {
    result.push({ segment: item.segment, index: item.index });
  }
  return result;
}

export function countGraphemes(text: string): number {
  let count = 0;
  for (const _ of graphemeSegmenter.segment(text)) {
    count++;
  }
  return count;
}

export function isAlnumGrapheme(segment: string): boolean {
  return ALNUM_GRAPHEME_RE.test(segment);
}

export function computeOrp(display: string): { orpOffset: number; orpLength: number } {
  if (!display) return { orpOffset: 0, orpLength: 0 };

  const segments = segmentGraphemes(display);
  const alnumIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (ALNUM_GRAPHEME_RE.test(segments[i].segment)) {
      alnumIndices.push(i);
    }
  }

  const len = alnumIndices.length;
  if (len === 0) {
    return { orpOffset: 0, orpLength: segments[0].segment.length };
  }

  let targetCleanIdx: number;
  if (len <= 1) targetCleanIdx = 0;
  else if (len <= 5) targetCleanIdx = 1;
  else if (len <= 9) targetCleanIdx = 2;
  else if (len <= 13) targetCleanIdx = 3;
  else targetCleanIdx = 4;

  const seg = segments[alnumIndices[targetCleanIdx]];
  return { orpOffset: seg.index, orpLength: seg.segment.length };
}

export function endsSentence(word: string): boolean {
  const clean = word.trim();
  if (!/[.!?]["'”’)\]]*$/.test(clean)) return false;
  const bare = clean.replace(/["'”’)\]]+$/, '');
  if (bare.endsWith('!') || bare.endsWith('?')) return true;
  if (ABBREV_END_RE.test(bare)) return false;
  if (/^(?:[A-Za-z]\.)+$/.test(bare)) return false;
  return true;
}

function isClauseEndText(display: string): boolean {
  if (display === '\u2014') return true;
  return /[,;:]["'”’)\]]*$/.test(display);
}

/**
 * Whether a bare superscript number after `before` reads as a reference mark rather
 * than an exponent: after punctuation or a word, but not after a digit (10⁶), a single
 * or two-letter symbol (x², m², cm²) or a unit (kHz²).
 */
export function supFollowsProse(before: string): boolean {
  if (/[.,;:!?"”’)\]]$/.test(before)) return true;
  const word = before.match(/\p{L}+$/u)?.[0] ?? '';
  return word.length >= 3 && !SHORT_UNITS.has(word);
}

function summarizeMeta(metas: CharMeta[], start: number, end: number): CharMeta {
  const total = Math.max(1, end - start);
  let flags: TokenFlagMask = TokenFlag.None;

  for (const bit of FORMAT_BITS) {
    let count = 0;
    for (let i = start; i < end; i++) {
      if ((metas[i].flags & bit) !== 0) count++;
    }
    if (count * 2 > total || (count === total && total > 0)) {
      flags |= bit;
    }
  }

  let linkUrl: string | null = null;
  let footnoteId: string | null = null;
  for (let i = start; i < end; i++) {
    if (!linkUrl && metas[i].linkUrl) linkUrl = metas[i].linkUrl;
    if (!footnoteId && metas[i].footnoteId) footnoteId = metas[i].footnoteId;
  }

  return { flags, linkUrl, footnoteId };
}

function extractAttachedSupStripped(
  fullText: string,
  metas: CharMeta[],
  start: number,
  end: number,
): string | null {
  let hasSup = false;
  let hasNonSup = false;
  for (let i = start; i < end; i++) {
    if ((metas[i].flags & TokenFlag.Sup) !== 0) hasSup = true;
    else hasNonSup = true;
  }
  if (!hasSup || !hasNonSup) return null;

  let stripped = '';
  let supRun = '';
  let supHasFootnote = false;
  let sawValidSupCitation = false;

  const flushSup = () => {
    if (!supRun) return;
    const trimmed = supRun.trim();
    const isBracketed = /^\[.+\]$/.test(trimmed);
    const isNumericSup = SUP_CITATION_RE.test(trimmed);
    if (isNumericSup && (supHasFootnote || isBracketed || supFollowsProse(stripped))) {
      sawValidSupCitation = true;
    } else {
      stripped += supRun;
    }
    supRun = '';
    supHasFootnote = false;
  };

  for (let i = start; i < end; i++) {
    if ((metas[i].flags & TokenFlag.Sup) !== 0) {
      supRun += fullText[i];
      if (metas[i].footnoteId) supHasFootnote = true;
    } else {
      flushSup();
      stripped += fullText[i];
    }
  }
  flushSup();

  if (!sawValidSupCitation || !stripped.trim()) return null;
  return stripped;
}

function compactBareUrl(
  tok: string,
  meta: CharMeta,
): { display: string; linkUrl: string | null } {
  if ((meta.flags & TokenFlag.Code) !== 0) return { display: tok, linkUrl: meta.linkUrl };
  if (countGraphemes(tok) < 22 || !URL_LIKE_RE.test(tok)) {
    return { display: tok, linkUrl: meta.linkUrl };
  }
  const tailMatch = tok.match(TRAILING_PUNCT_RE);
  const tail = tailMatch ? tailMatch[0] : '';
  const bare = tail ? tok.slice(0, -tail.length) : tok;
  try {
    const asUrl = /^https?:\/\//i.test(bare) ? bare : `https://${bare}`;
    const parsed = new URL(asUrl);
    const host = parsed.hostname.replace(/^www\./i, '');
    const hasPath = (parsed.pathname && parsed.pathname !== '/') || Boolean(parsed.search) || Boolean(parsed.hash);
    return {
      display: `🔗 ${host}${hasPath ? '…' : ''}${tail}`,
      linkUrl: meta.linkUrl ?? asUrl,
    };
  } catch {
    return { display: tok, linkUrl: meta.linkUrl };
  }
}

function splitCompoundSegment(
  segment: string,
  delim: '-' | '/',
): string[] {
  const parts = delim === '-' ? segment.split(/(?<=-)/) : segment.split(/(?<=\/)/);
  const filtered = parts.filter(Boolean);
  if (filtered.length <= 1) return [segment];
  if (filtered[0] === delim) {
    filtered[1] = filtered[0] + filtered[1];
    filtered.shift();
  }
  return filtered.length > 1 ? filtered : [segment];
}

function splitChunkIntoPieces(
  fullText: string,
  metas: CharMeta[],
  start: number,
  end: number,
): RawTokenPiece[] {
  const tok = fullText.slice(start, end);
  const meta = summarizeMeta(metas, start, end);
  const strippedFromSup = extractAttachedSupStripped(fullText, metas, start, end);

  // Keep URLs intact (compacting bare URLs >= 22 chars outside Code)
  if (URL_LIKE_RE.test(tok)) {
    const compacted = compactBareUrl(tok, meta);
    return [
      {
        raw: tok,
        display: compacted.display,
        strippedDisplay: strippedFromSup,
        continuation: null,
        flags: meta.flags,
        linkUrl: compacted.linkUrl,
        footnoteId: meta.footnoteId,
      },
    ];
  }

  const pieces: RawTokenPiece[] = [];
  const dashSplitRe = /(\u2014|\u2013)/;
  const subParts = tok.includes('\u2014') || tok.includes('\u2013') ? tok.split(dashSplitRe) : [tok];

  let cursor = start;
  for (const part of subParts) {
    if (!part) continue;
    const partStart = cursor;
    const partEnd = cursor + part.length;
    cursor = partEnd;

    const partMeta = subParts.length === 1 ? meta : summarizeMeta(metas, partStart, partEnd);
    const partStripped =
      subParts.length === 1 ? strippedFromSup : extractAttachedSupStripped(fullText, metas, partStart, partEnd);

    if (part === '\u2014' || part === '\u2013') {
      pieces.push({
        raw: part,
        display: part,
        strippedDisplay: null,
        continuation: null,
        flags: partMeta.flags,
        linkUrl: partMeta.linkUrl,
        footnoteId: partMeta.footnoteId,
      });
      continue;
    }

    const gLen = countGraphemes(part);
    const isMath = (partMeta.flags & TokenFlag.Math) !== 0;
    if (!isMath && gLen > 14 && part.includes('-') && /\p{L}/u.test(part) && !URL_LIKE_RE.test(part)) {
      const splits = splitCompoundSegment(part, '-');
      if (splits.length > 1) {
        let sCursor = partStart;
        for (let idx = 0; idx < splits.length; idx++) {
          const s = splits[idx];
          const sMeta = summarizeMeta(metas, sCursor, sCursor + s.length);
          const sStripped = extractAttachedSupStripped(fullText, metas, sCursor, sCursor + s.length);
          sCursor += s.length;
          pieces.push({
            raw: s,
            display: s,
            strippedDisplay: sStripped,
            continuation: idx === 0 ? null : '-',
            flags: sMeta.flags,
            linkUrl: sMeta.linkUrl,
            footnoteId: sMeta.footnoteId,
          });
        }
        continue;
      }
    }

    if (!isMath && gLen > 14 && part.includes('/') && /\p{L}/u.test(part) && !URL_LIKE_RE.test(part)) {
      const splits = splitCompoundSegment(part, '/');
      if (splits.length > 1) {
        let sCursor = partStart;
        for (let idx = 0; idx < splits.length; idx++) {
          const s = splits[idx];
          const sMeta = summarizeMeta(metas, sCursor, sCursor + s.length);
          const sStripped = extractAttachedSupStripped(fullText, metas, sCursor, sCursor + s.length);
          sCursor += s.length;
          pieces.push({
            raw: s,
            display: s,
            strippedDisplay: sStripped,
            continuation: idx === 0 ? null : '/',
            flags: sMeta.flags,
            linkUrl: sMeta.linkUrl,
            footnoteId: sMeta.footnoteId,
          });
        }
        continue;
      }
    }

    pieces.push({
      raw: part,
      display: part,
      strippedDisplay: partStripped,
      continuation: null,
      flags: partMeta.flags,
      linkUrl: partMeta.linkUrl,
      footnoteId: partMeta.footnoteId,
    });
  }

  return pieces;
}

function canMergeNumberUnit(a: RawTokenPiece, b: RawTokenPiece): boolean {
  if (a.continuation !== null || b.continuation !== null) return false;
  if (a.strippedDisplay !== null || b.strippedDisplay !== null) return false;
  if (a.linkUrl !== b.linkUrl) return false;
  if (a.footnoteId !== b.footnoteId) return false;
  if ((a.flags & TokenFlag.Code) !== (b.flags & TokenFlag.Code)) return false;

  const combined = `${a.display}\u00A0${b.display}`;
  if (countGraphemes(combined) > 10) return false;

  // Case 1: [number, SHORT_UNITS]
  if (NUMBER_ONLY_RE.test(a.display)) {
    const unitCore = b.display.replace(TRAILING_PUNCT_RE, '');
    if (SHORT_UNITS.has(unitCore)) return true;
  }

  // Case 2: [UNIT_PREFIX_LABELS, number]
  if (UNIT_PREFIX_LABELS.has(a.display.toLowerCase()) && LABEL_NUMBER_RE.test(b.display)) {
    return true;
  }

  return false;
}

export function tokenizeInlines(
  inlines: InlineSpan[],
  blockId: number,
  headingIndex: number,
  isHeading: boolean,
  startTokenIndex: number,
  startSentenceId: number,
): { tokens: Token[]; nextSentenceId: number } {
  let fullText = '';
  const metas: CharMeta[] = [];

  for (const span of inlines) {
    if (!span.text) continue;
    const meta: CharMeta = {
      flags: span.flags,
      linkUrl: span.linkUrl ?? null,
      footnoteId: span.footnoteId ?? null,
    };
    fullText += span.text;
    for (let i = 0; i < span.text.length; i++) {
      metas.push(meta);
    }
  }

  if (!fullText.trim()) {
    return { tokens: [], nextSentenceId: startSentenceId };
  }

  const rawPieces: RawTokenPiece[] = [];
  const wordRe = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = wordRe.exec(fullText)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    rawPieces.push(...splitChunkIntoPieces(fullText, metas, start, end));
  }

  // Merge number + short unit / label pairs
  const mergedPieces: RawTokenPiece[] = [];
  for (let i = 0; i < rawPieces.length; i++) {
    const curr = rawPieces[i];
    const next = i + 1 < rawPieces.length ? rawPieces[i + 1] : null;
    if (next && canMergeNumberUnit(curr, next)) {
      mergedPieces.push({
        raw: `${curr.raw}\u00A0${next.raw}`,
        display: `${curr.display}\u00A0${next.display}`,
        strippedDisplay: null,
        continuation: curr.continuation,
        flags: curr.flags | next.flags,
        linkUrl: curr.linkUrl,
        footnoteId: curr.footnoteId,
      });
      i++;
    } else {
      mergedPieces.push(curr);
    }
  }

  const tokens: Token[] = [];
  let sentenceId = startSentenceId;
  let prevEndedSentence = false;

  for (let i = 0; i < mergedPieces.length; i++) {
    const p = mergedPieces[i];
    let flags = p.flags;
    if (isHeading) flags |= TokenFlag.HeadingWord;

    const isSentEnd = endsSentence(p.strippedDisplay ?? p.display);
    if (isSentEnd) {
      flags |= TokenFlag.SentenceEnd;
    } else if (isClauseEndText(p.strippedDisplay ?? p.display)) {
      flags |= TokenFlag.ClauseEnd;
    }

    const orp = computeOrp(p.display);
    const token: Token = {
      index: startTokenIndex + i,
      blockId,
      sentenceId,
      headingIndex,
      raw: p.raw,
      display: p.display,
      strippedDisplay: p.strippedDisplay,
      orpOffset: orp.orpOffset,
      orpLength: orp.orpLength,
      continuation: p.continuation,
      linkUrl: p.linkUrl,
      footnoteId: p.footnoteId,
      parenContext: [],
      parenDepth: 0,
      complexityFactor: 1.0,
      flags,
    };

    if (p.strippedDisplay !== null) {
      const strippedOrp = computeOrp(p.strippedDisplay);
      token.strippedOrpOffset = strippedOrp.orpOffset;
      token.strippedOrpLength = strippedOrp.orpLength;
    }

    tokens.push(token);

    if (isSentEnd) {
      sentenceId++;
      prevEndedSentence = true;
    } else {
      prevEndedSentence = false;
    }
  }

  const nextSentenceId = tokens.length > 0 && !prevEndedSentence ? sentenceId + 1 : sentenceId;
  return { tokens, nextSentenceId };
}
