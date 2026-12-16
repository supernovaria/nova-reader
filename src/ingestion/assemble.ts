import { computeDocId } from '../shared/hash';
import {
  TokenFlag,
  type Block,
  type HeadingNode,
  type NovaDocument,
  type RawBlock,
  type RawIngestResult,
  type Token,
} from '../shared/types';
import { markCitations } from './citations';
import { buildPhraseChunks, scoreComplexity } from './complexity';
import { computeOrp, tokenizeInlines } from './tokenizer';

const OPEN_TO_CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE_TO_OPEN: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function mediaPlaceholder(block: Extract<RawBlock, { type: 'figure' | 'code-block' | 'table' | 'math-block' }>): string {
  switch (block.type) {
    case 'figure':
      return '\u{1F5BC}';
    case 'code-block':
      return '</>';
    case 'table':
      return '⊞';
    case 'math-block':
      return '∑';
  }
}

function computePairedDashes(tokens: Token[]): void {
  let emDashes: number[] = [];
  let enDashes: number[] = [];
  let currentSentenceId = -1;

  const flush = () => {
    const emPairs = Math.floor(emDashes.length / 2) * 2;
    for (let k = 0; k < emPairs; k++) {
      tokens[emDashes[k]].flags |= TokenFlag.PairedDash;
    }
    const enPairs = Math.floor(enDashes.length / 2) * 2;
    for (let k = 0; k < enPairs; k++) {
      tokens[enDashes[k]].flags |= TokenFlag.PairedDash;
    }
    emDashes = [];
    enDashes = [];
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.sentenceId !== currentSentenceId) {
      flush();
      currentSentenceId = tok.sentenceId;
    }

    if ((tok.flags & (TokenFlag.Citation | TokenFlag.InspectableMedia)) === 0) {
      if (tok.display === '\u2014') {
        emDashes.push(i);
      } else if (tok.display === '\u2013') {
        const prev = i > 0 && tokens[i - 1].blockId === tok.blockId ? tokens[i - 1].display : '';
        const next = i + 1 < tokens.length && tokens[i + 1].blockId === tok.blockId ? tokens[i + 1].display : '';
        const isNumericRange = /\d$/.test(prev) && /^\d/.test(next);
        if (!isNumericRange) {
          enDashes.push(i);
        }
      }
    }
  }
  flush();
}

/** A quote mark that opens or closes a matched pair: token index, offset in `display`, cue glyph. */
interface QuoteEvent {
  open: boolean;
  pairId: number;
  cue: string;
}

/** Leading characters a quote may follow at the start of a word, e.g. `(\u201cword` or `\u201c\u2018word`. */
const QUOTE_LEAD = /^[([{\u201c\u2018"]*$/;
/** Trailing characters a closing quote may precede at the end of a word, e.g. `word.\u201d)` */
const QUOTE_TAIL = /^[.,;:!?\u2026)\]}\u201d\u2019"]*$/;

/**
 * Pre-match quotation marks within one block, so an unbalanced mark never opens a context that
 * leaks over the rest of the block. Curly double quotes pair anywhere; curly single quotes only
 * open at a word start and close at a word end (a mid-word \u2019 is an apostrophe); straight double
 * quotes pair the same way and only when a partner exists in the block. Straight single quotes
 * are never treated as quotes: they are far more often apostrophes (`'90s`, `students'`, 5'10").
 */
export function matchQuotes(tokens: readonly Token[], from: number, to: number): Map<number, Map<number, QuoteEvent>> {
  type Cand = { tok: number; pos: number; kind: 'double' | 'single' | 'straight'; canOpen: boolean; canClose: boolean };
  const cands: Cand[] = [];
  for (let i = from; i < to; i++) {
    const tok = tokens[i];
    if (tok.flags & (TokenFlag.InspectableMedia | TokenFlag.Math | TokenFlag.Code)) continue;
    const text = tok.display;
    for (let c = 0; c < text.length; c++) {
      const ch = text[c];
      if (ch !== '\u201c' && ch !== '\u201d' && ch !== '\u2018' && ch !== '\u2019' && ch !== '"') continue;
      const atStart = QUOTE_LEAD.test(text.slice(0, c)) && c + 1 < text.length;
      const atEnd = QUOTE_TAIL.test(text.slice(c + 1)) && c > 0;
      if (ch === '\u201c') cands.push({ tok: i, pos: c, kind: 'double', canOpen: true, canClose: false });
      else if (ch === '\u201d') cands.push({ tok: i, pos: c, kind: 'double', canOpen: false, canClose: true });
      else if (ch === '\u2018') {
        if (atStart) cands.push({ tok: i, pos: c, kind: 'single', canOpen: true, canClose: false });
      } else if (ch === '\u2019') {
        if (atEnd) cands.push({ tok: i, pos: c, kind: 'single', canOpen: false, canClose: true });
      } else if (atStart || atEnd) {
        // A straight quote opens at a word start and closes at a word end; a lone `"` or one
        // after a digit (5'10") does neither.
        const afterDigit = c > 0 && /\d/.test(text[c - 1]);
        cands.push({ tok: i, pos: c, kind: 'straight', canOpen: atStart, canClose: atEnd && !afterDigit });
      }
    }
  }

  const events = new Map<number, Map<number, QuoteEvent>>();
  const add = (cand: Cand, ev: QuoteEvent) => {
    let m = events.get(cand.tok);
    if (!m) events.set(cand.tok, (m = new Map()));
    m.set(cand.pos, ev);
  };
  const pending: Record<Cand['kind'], Cand[]> = { double: [], single: [], straight: [] };
  let nextPair = 0;
  for (const cand of cands) {
    const stack = pending[cand.kind];
    // A mark that could do either (a straight quote) closes when one is pending, else opens
    if (cand.canClose && stack.length > 0) {
      const opener = stack.pop()!;
      const pairId = nextPair++;
      const cue = cand.kind === 'single' ? '\u2018' : '\u201c';
      add(opener, { open: true, pairId, cue });
      add(cand, { open: false, pairId, cue });
    } else if (cand.canOpen) {
      // Straight quotes do not nest: a second opener replaces an unclosed one
      if (cand.kind === 'straight') stack.length = 0;
      stack.push(cand);
    }
  }
  return events;
}

type CueEntry = { ch: string; kind: 'paren' | 'dash' | 'quote'; pairId?: number };

/**
 * Per token: `parenContext` / `parenDepth` (brackets and paired dashes; drives dimming and
 * complexity) and `cueContext` / `cueClose` (the RSVP cues: every open delimiter including
 * quotes, in nesting order, and the closing brackets to echo after a word inside brackets).
 */
function populateParenContext(tokens: Token[]): void {
  let stack: CueEntry[] = [];
  let currentBlockId = -1;
  let quoteEvents = new Map<number, Map<number, QuoteEvent>>();

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.blockId !== currentBlockId) {
      stack = [];
      currentBlockId = tok.blockId;
      let end = i;
      while (end < tokens.length && tokens[end].blockId === currentBlockId) end++;
      quoteEvents = matchQuotes(tokens, i, end);
    }

    const before = stack;
    tok.parenContext = before.filter((e) => e.kind !== 'quote').map((e) => e.ch);
    tok.cueContext = before.map((e) => e.ch);
    let maxDepth = tok.parenContext.length;
    stack = [...stack];
    const closedHere = new Set<CueEntry>();
    const openedHere: CueEntry[] = [];

    if ((tok.flags & TokenFlag.InspectableMedia) === 0) {
      if ((tok.flags & TokenFlag.PairedDash) !== 0) {
        const dashIdx = stack.findIndex((e) => e.kind === 'dash');
        if (dashIdx >= 0) {
          stack.splice(dashIdx, 1);
        } else {
          stack.push({ ch: '\u2013', kind: 'dash' });
        }
      }

      const text = tok.display;
      const quotes = quoteEvents.get(i);
      for (let c = 0; c < text.length; c++) {
        const ch = text[c];
        const q = quotes?.get(c);
        if (q) {
          if (q.open) {
            stack.push({ ch: q.cue, kind: 'quote', pairId: q.pairId });
          } else {
            const at = stack.findIndex((e) => e.kind === 'quote' && e.pairId === q.pairId);
            if (at >= 0) stack.splice(at, 1);
          }
        } else if (ch in OPEN_TO_CLOSE) {
          const entry: CueEntry = { ch, kind: 'paren' };
          stack.push(entry);
          openedHere.push(entry);
        } else if (ch in CLOSE_TO_OPEN) {
          const targetOpen = CLOSE_TO_OPEN[ch];
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s].kind === 'paren' && stack[s].ch === targetOpen) {
              closedHere.add(stack[s]);
              stack.splice(s, 1);
              break;
            }
          }
        }
        const depth = stack.filter((e) => e.kind !== 'quote').length;
        if (depth > maxDepth) maxDepth = depth;
      }
      const dashDepth = stack.filter((e) => e.kind !== 'quote').length;
      if (dashDepth > maxDepth) maxDepth = dashDepth;
    }

    // Brackets this word sits inside and does not close itself, innermost first
    const enclosing = [...before.filter((e) => e.kind === 'paren'), ...openedHere].filter(
      (e) => !closedHere.has(e),
    );
    tok.cueClose = enclosing.reverse().map((e) => OPEN_TO_CLOSE[e.ch]);
    tok.parenDepth = maxDepth;
  }
}

export function assembleDocument(raw: RawIngestResult): NovaDocument {
  const blocks: Block[] = [];
  const headings: HeadingNode[] = [];
  const tokens: Token[] = [];
  const sampleParts: string[] = [];
  let sampleLen = 0;

  const appendSample = (text: string) => {
    if (sampleLen >= 512 || !text) return;
    sampleParts.push(text);
    sampleLen += text.length + 1;
  };

  let sentenceId = 0;
  let currentHeadingIndex = -1;

  for (let blockId = 0; blockId < raw.blocks.length; blockId++) {
    const rawBlock = raw.blocks[blockId];

    if (
      rawBlock.type === 'figure' ||
      rawBlock.type === 'code-block' ||
      rawBlock.type === 'table' ||
      rawBlock.type === 'math-block'
    ) {
      const display = mediaPlaceholder(rawBlock);
      const tokenIndex = tokens.length;
      const orp = computeOrp(display);

      tokens.push({
        index: tokenIndex,
        blockId,
        sentenceId,
        headingIndex: currentHeadingIndex,
        raw: display,
        display,
        strippedDisplay: null,
        orpOffset: orp.orpOffset,
        orpLength: orp.orpLength,
        continuation: null,
        linkUrl: null,
        footnoteId: null,
        parenContext: [],
        parenDepth: 0,
        complexityFactor: 1.0,
        flags: TokenFlag.InspectableMedia | TokenFlag.BlockEnd,
      });

      sentenceId++;

      if (rawBlock.type === 'figure') {
        blocks.push({ ...rawBlock, id: blockId, tokenIndex });
        appendSample(rawBlock.alt || rawBlock.captionText || '');
      } else if (rawBlock.type === 'code-block') {
        blocks.push({ ...rawBlock, id: blockId, tokenIndex });
        appendSample(rawBlock.code.slice(0, 160));
      } else if (rawBlock.type === 'table') {
        blocks.push({ ...rawBlock, id: blockId, tokenIndex });
        appendSample(rawBlock.headers.join(' '));
      } else {
        blocks.push({ ...rawBlock, id: blockId, tokenIndex });
        appendSample(rawBlock.tex);
      }
      continue;
    }

    if (rawBlock.type === 'hr') {
      const pos = tokens.length;
      blocks.push({ id: blockId, type: 'hr', startToken: pos, endToken: pos });
      continue;
    }

    const startToken = tokens.length;

    if (rawBlock.type === 'heading') {
      if (headings.length > 0) {
        headings[headings.length - 1].endToken = startToken;
      }
      const title = rawBlock.inlines.map((s) => s.text).join('').replace(/\s+/g, ' ').trim();
      currentHeadingIndex = headings.length;
      headings.push({
        headingIndex: currentHeadingIndex,
        blockId,
        level: rawBlock.level,
        title,
        startToken,
        endToken: startToken,
      });
    }

    const { tokens: blockTokens, nextSentenceId } = tokenizeInlines(
      rawBlock.inlines,
      blockId,
      currentHeadingIndex,
      rawBlock.type === 'heading',
      startToken,
      sentenceId,
    );

    if (blockTokens.length > 0) {
      markCitations(blockTokens);
      blockTokens[blockTokens.length - 1].flags |= TokenFlag.BlockEnd;
      tokens.push(...blockTokens);
      sentenceId = nextSentenceId;
    }

    const endToken = tokens.length;
    blocks.push({
      ...rawBlock,
      id: blockId,
      startToken,
      endToken,
    });

    appendSample(rawBlock.inlines.map((s) => s.text).join(''));
  }

  if (headings.length > 0) {
    headings[headings.length - 1].endToken = tokens.length;
  }

  computePairedDashes(tokens);
  populateParenContext(tokens);
  scoreComplexity(tokens);

  const sentenceStarts: number[] = [];
  for (const tok of tokens) {
    while (sentenceStarts.length <= tok.sentenceId) {
      sentenceStarts.push(tok.index);
    }
  }

  const chunks2 = buildPhraseChunks(tokens, 2);
  const chunks3 = buildPhraseChunks(tokens, 3);

  const id = computeDocId({
    url: raw.meta.url,
    title: raw.meta.title,
    contentSample: sampleParts.join(' ').slice(0, 512),
    isSelection: raw.meta.sourceType === 'selection',
  });

  return {
    id,
    meta: {
      ...raw.meta,
      createdAt: Date.now(),
    },
    blocks,
    headings,
    footnotes: raw.footnotes,
    ...(raw.anchors && Object.keys(raw.anchors).length > 0 ? { anchors: raw.anchors } : {}),
    ...(raw.math && Object.keys(raw.math).length > 0 ? { math: raw.math } : {}),
    tokens,
    sentenceStarts,
    chunks2,
    chunks3,
  };
}
