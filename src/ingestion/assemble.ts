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

function populateParenContext(tokens: Token[]): void {
  let stack: string[] = [];
  let currentBlockId = -1;

  for (const tok of tokens) {
    if (tok.blockId !== currentBlockId) {
      stack = [];
      currentBlockId = tok.blockId;
    }

    tok.parenContext = [...stack];
    let maxDepth = stack.length;

    if ((tok.flags & TokenFlag.InspectableMedia) === 0) {
      if ((tok.flags & TokenFlag.PairedDash) !== 0) {
        const dashIdx = stack.indexOf('\u2013');
        if (dashIdx >= 0) {
          stack.splice(dashIdx, 1);
        } else {
          stack.push('\u2013');
          if (stack.length > maxDepth) maxDepth = stack.length;
        }
      }

      const text = tok.display;
      for (let c = 0; c < text.length; c++) {
        const ch = text[c];
        if (ch in OPEN_TO_CLOSE) {
          stack.push(ch);
          if (stack.length > maxDepth) maxDepth = stack.length;
        } else if (ch in CLOSE_TO_OPEN) {
          const targetOpen = CLOSE_TO_OPEN[ch];
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s] === targetOpen) {
              stack.splice(s, 1);
              break;
            }
          }
        }
      }
    }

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
