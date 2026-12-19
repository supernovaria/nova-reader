import { COMMON_FUNCTION_WORDS } from '../shared/constants';
import { TokenFlag, type PhraseChunk, type Token } from '../shared/types';
import { countGraphemes, segmentGraphemes } from '../shared/graphemes';
import { isAlnumGrapheme } from './tokenizer';

const UNPUNCTUATED_WORD_RE = /^[\p{L}\p{N}'’]+$/u;
const DIGIT_OR_MATH_RE = /[\d=+\-−×÷±≈≠≤≥<>%∑∏∫√∞^]/;
const MID_WORD_CAP_RE = /[a-z][A-Z]/;

function isFunctionWord(display: string, requireUnpunctuated: boolean): boolean {
  if (requireUnpunctuated && !UNPUNCTUATED_WORD_RE.test(display)) return false;
  const bare = display.replace(/^[^a-zA-Z'’]+|[^a-zA-Z'’]+$/g, '').toLowerCase();
  return bare.length > 0 && COMMON_FUNCTION_WORDS.has(bare);
}

function isAcronymOrMidCap(display: string): boolean {
  const core = display.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!core) return false;
  if (MID_WORD_CAP_RE.test(core)) return true;
  const upperMatches = core.match(/[A-Z]/g);
  if (upperMatches && upperMatches.length >= 2 && !/[a-z]/.test(core)) {
    return true;
  }
  return false;
}

export function scoreComplexity(tokens: Token[]): void {
  for (const tok of tokens) {
    if ((tok.flags & TokenFlag.InspectableMedia) !== 0) {
      tok.complexityFactor = 1.0;
      continue;
    }

    const text = tok.display;
    let factor = isFunctionWord(text, true) ? 0.9 : 1.0;

    let alnumCount = 0;
    for (const seg of segmentGraphemes(text)) {
      if (isAlnumGrapheme(seg.segment)) alnumCount++;
    }
    if (alnumCount > 9) {
      factor += Math.min(0.22, (alnumCount - 9) * 0.03);
    }

    if ((tok.flags & TokenFlag.Code) !== 0) {
      factor += 0.18;
    }

    if (isAcronymOrMidCap(text)) {
      factor += 0.1;
    }

    let digitMathCount = 0;
    for (let i = 0; i < text.length; i++) {
      if (DIGIT_OR_MATH_RE.test(text[i])) digitMathCount++;
    }
    if (digitMathCount >= 3) {
      factor += 0.15;
    }

    if (tok.parenDepth >= 1) {
      factor += 0.06;
    }

    tok.complexityFactor = Math.round(Math.min(1.35, Math.max(0.88, factor)) * 1000) / 1000;
  }
}

function canJoinTokens(prev: Token, next: Token): boolean {
  if (next.blockId !== prev.blockId) return false;
  if ((prev.flags & TokenFlag.InspectableMedia) !== 0) return false;
  if ((next.flags & TokenFlag.InspectableMedia) !== 0) return false;
  if ((prev.flags & (TokenFlag.SentenceEnd | TokenFlag.ClauseEnd | TokenFlag.BlockEnd)) !== 0) return false;
  if ((prev.flags & TokenFlag.Citation) !== (next.flags & TokenFlag.Citation)) return false;
  if (next.continuation !== null) return false;
  if (next.display === '\u2014') return false;
  return true;
}

function computeChunkOrp(tokens: Token[], start: number, end: number, joinedText: string): { orpOffset: number; orpLength: number } {
  const count = end - start;
  if (count === 1) {
    return { orpOffset: tokens[start].orpOffset, orpLength: tokens[start].orpLength };
  }

  // Anchor on primary content word's ORP for [func + content] 2-word chunks
  if (count === 2 && isFunctionWord(tokens[start].display, false) && !isFunctionWord(tokens[start + 1].display, false)) {
    return {
      orpOffset: tokens[start].display.length + 1 + tokens[start + 1].orpOffset,
      orpLength: tokens[start + 1].orpLength,
    };
  }

  const segments = segmentGraphemes(joinedText);
  const alnumIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (isAlnumGrapheme(segments[i].segment)) {
      alnumIndices.push(i);
    }
  }

  if (alnumIndices.length === 0) {
    return { orpOffset: 0, orpLength: segments[0]?.segment.length ?? 0 };
  }

  const targetAlnumIdx = Math.min(alnumIndices.length - 1, Math.floor(alnumIndices.length * 0.38));
  const seg = segments[alnumIndices[targetAlnumIdx]];
  return { orpOffset: seg.index, orpLength: seg.segment.length };
}

function maxChunkReach(tokens: Token[], start: number, chunkSize: 2 | 3, maxGraphemes: number): number {
  let end = start + 1;
  let text = tokens[start].display;
  while (end < tokens.length && end - start < chunkSize) {
    if (!canJoinTokens(tokens[end - 1], tokens[end])) break;
    const candidate = `${text} ${tokens[end].display}`;
    if (countGraphemes(candidate) > maxGraphemes) break;
    text = candidate;
    end++;
  }
  return end;
}

function canLeadFunctionPhrase(tokens: Token[], start: number, chunkSize: 2 | 3, maxGraphemes: number): boolean {
  if (!isFunctionWord(tokens[start].display, false)) return false;
  const reach = maxChunkReach(tokens, start, chunkSize, maxGraphemes);
  for (let k = start + 1; k < reach; k++) {
    if (!isFunctionWord(tokens[k].display, false)) return true;
  }
  return false;
}

export function buildPhraseChunks(tokens: Token[], chunkSize: 2 | 3): PhraseChunk[] {
  const chunks: PhraseChunk[] = [];
  const maxGraphemes = chunkSize === 2 ? 16 : 22;
  let i = 0;

  while (i < tokens.length) {
    const startTok = tokens[i];
    if ((startTok.flags & TokenFlag.InspectableMedia) !== 0) {
      chunks.push({
        chunkIndex: chunks.length,
        startToken: i,
        endToken: i + 1,
        text: startTok.display,
        orpOffset: startTok.orpOffset,
        orpLength: startTok.orpLength,
      });
      i++;
      continue;
    }

    let end = maxChunkReach(tokens, i, chunkSize, maxGraphemes);

    // Prefer binding leading function words to their head content word rather
    // than stranding a trailing function word on the previous chunk.
    if (end - i >= 2) {
      if (chunkSize === 2) {
        if (!isFunctionWord(tokens[i].display, false) && isFunctionWord(tokens[i + 1].display, false)) {
          if (i + 2 < tokens.length && canJoinTokens(tokens[i + 1], tokens[i + 2])) {
            const nextPairText = `${tokens[i + 1].display} ${tokens[i + 2].display}`;
            if (!isFunctionWord(tokens[i + 2].display, false) && countGraphemes(nextPairText) <= maxGraphemes) {
              end = i + 1;
            }
          }
        }
      } else {
        // chunkSize === 3
        if (end - i === 3) {
          if (isFunctionWord(tokens[i + 2].display, false) && canLeadFunctionPhrase(tokens, i + 2, 3, maxGraphemes)) {
            end = i + 2;
          } else if (
            !isFunctionWord(tokens[i].display, false) &&
            isFunctionWord(tokens[i + 1].display, false) &&
            isFunctionWord(tokens[i + 2].display, false) &&
            canLeadFunctionPhrase(tokens, i + 1, 3, maxGraphemes)
          ) {
            end = i + 1;
          }
        } else if (end - i === 2) {
          if (!isFunctionWord(tokens[i].display, false) && canLeadFunctionPhrase(tokens, i + 1, 3, maxGraphemes)) {
            end = i + 1;
          }
        }
      }
    }

    const parts: string[] = [];
    for (let k = i; k < end; k++) {
      parts.push(tokens[k].display);
    }
    const text = parts.join(' ');
    const orp = computeChunkOrp(tokens, i, end, text);

    chunks.push({
      chunkIndex: chunks.length,
      startToken: i,
      endToken: end,
      text,
      orpOffset: orp.orpOffset,
      orpLength: orp.orpLength,
    });
    i = end;
  }

  return chunks;
}
