import { proseEndSlot } from './feedback/CompletionReward';
import { safeImageUrl, safeLinkUrl } from '../shared/safe-url';
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { asideRuns, type AsideKind } from '../shared/asides';

const ASIDE_HIGHLIGHTS = ['nova-aside-1', 'nova-aside-2', 'nova-aside-3'] as const;
import { CITATION_MARKER_GLYPHS, fontStack, type CitationMarkerStyle } from '../shared/settings';
import type { StageHandle } from './stage-handle';
import { sameDocumentUrl } from '../shared/find-on-page';
import { buildMathElement, splitMathToken } from '../shared/math-render';
import { updateSettings } from '../storage/settings-store';
import { searchState } from './search/search-state';
import {
  CollapsedSectionStub,
  blockFirstToken,
  hiddenSectionAt,
  mapBlocksToHiddenSections,
} from './prose/collapsed-section';

import {
  TokenFlag,
  type Block,
  type NovaDocument,
  type StageProps,
  type Token,
  type ViewRequest,
} from '../shared/types';

export interface ProseStageProps extends StageProps {
  compactStrip?: boolean;
}

interface TokenDomAnchor {
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
}

interface TextNodeTokenEntry {
  start: number;
  end: number;
  tokenIndex: number;
}

interface PendingSelection {
  startToken: number;
  endToken: number;
  rect: DOMRect;
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const HAS_ALNUM_RE = /\p{L}|\p{N}/u;
const FORMAT_WRAPPER_MASK =
  TokenFlag.Bold |
  TokenFlag.Italic |
  TokenFlag.Code |
  TokenFlag.Strike |
  TokenFlag.Sup |
  TokenFlag.Sub;

function getHighlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') {
    return null;
  }
  return (CSS as unknown as { highlights: HighlightRegistryLike }).highlights;
}

function getSelectionRange(rootNode: Document | ShadowRoot): Range | StaticRange | null {
  const sel =
    rootNode instanceof ShadowRoot && typeof (rootNode as unknown as { getSelection?: () => Selection | null }).getSelection === 'function'
      ? (rootNode as unknown as { getSelection: () => Selection | null }).getSelection()
      : document.getSelection();
  if (!sel) return null;

  if (rootNode instanceof ShadowRoot && typeof (sel as unknown as { getComposedRanges?: (opts: { shadowRoots: ShadowRoot[] }) => StaticRange[] }).getComposedRanges === 'function') {
    const composed = (sel as unknown as { getComposedRanges: (opts: { shadowRoots: ShadowRoot[] }) => StaticRange[] }).getComposedRanges({
      shadowRoots: [rootNode],
    });
    if (composed && composed.length > 0) {
      return composed[0];
    }
  }

  if (sel.rangeCount > 0) {
    return sel.getRangeAt(0);
  }
  return null;
}

function clearSelection(rootNode: Document | ShadowRoot): void {
  const sel =
    rootNode instanceof ShadowRoot && typeof (rootNode as unknown as { getSelection?: () => Selection | null }).getSelection === 'function'
      ? (rootNode as unknown as { getSelection: () => Selection | null }).getSelection()
      : document.getSelection();
  sel?.removeAllRanges();
}

function resolveCaretPoint(
  e: MouseEvent,
  rootNode: Document | ShadowRoot,
): { node: Node; offset: number } | null {
  const docAny = document as unknown as {
    caretPositionFromPoint?: (
      x: number,
      y: number,
      opts?: { shadowRoots?: ShadowRoot[] },
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  if (rootNode instanceof ShadowRoot) {
    const pos = docAny.caretPositionFromPoint?.(e.clientX, e.clientY, {
      shadowRoots: [rootNode],
    });
    if (pos?.offsetNode) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
    const rootWithCaret = rootNode as unknown as {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const r = rootWithCaret.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r) {
      return { node: r.startContainer, offset: r.startOffset };
    }
    return null;
  }

  const pos = docAny.caretPositionFromPoint?.(e.clientX, e.clientY);
  if (pos?.offsetNode) {
    return { node: pos.offsetNode, offset: pos.offset };
  }
  const r = docAny.caretRangeFromPoint?.(e.clientX, e.clientY);
  if (r) {
    return { node: r.startContainer, offset: r.startOffset };
  }
  return null;
}

function lookupTokenInEntries(entries: TextNodeTokenEntry[], offset: number): number | null {
  if (entries.length === 0) return null;
  for (const entry of entries) {
    if (offset >= entry.start && offset <= entry.end) {
      return entry.tokenIndex;
    }
  }
  let best = entries[0];
  let bestDist = Infinity;
  for (const entry of entries) {
    const dist = Math.min(Math.abs(offset - entry.start), Math.abs(offset - entry.end));
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best.tokenIndex;
}

function findBoundaryToken(
  node: Node,
  offset: number,
  isEnd: boolean,
  articleEl: HTMLElement,
  textNodeMap: WeakMap<Text, TextNodeTokenEntry[]>,
): number | null {
  if (!articleEl.contains(node)) return null;

  if (node.nodeType === Node.TEXT_NODE) {
    const entries = textNodeMap.get(node as Text);
    if (!entries || entries.length === 0) return null;
    if (isEnd) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].start < offset) return entries[i].tokenIndex;
      }
      return entries[0].tokenIndex;
    }
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].end > offset) return entries[i].tokenIndex;
    }
    return entries[entries.length - 1].tokenIndex;
  }

  const walker = document.createTreeWalker(articleEl, NodeFilter.SHOW_TEXT);
  if (isEnd) {
    const targetChild = offset > 0 ? node.childNodes[offset - 1] ?? node : node;
    walker.currentNode = targetChild;
    let cur: Node | null = walker.currentNode;
    if (cur.nodeType !== Node.TEXT_NODE) {
      // Descend to last text node inside targetChild if offset > 0, else walk backward
      if (offset > 0 && targetChild !== node) {
        let lastText: Text | null = null;
        const inner = document.createTreeWalker(targetChild, NodeFilter.SHOW_TEXT);
        while (inner.nextNode()) {
          lastText = inner.currentNode as Text;
        }
        if (lastText) {
          const entries = textNodeMap.get(lastText);
          if (entries?.length) return entries[entries.length - 1].tokenIndex;
        }
      }
      cur = walker.previousNode();
    }
    while (cur) {
      if (cur.nodeType === Node.TEXT_NODE) {
        const entries = textNodeMap.get(cur as Text);
        if (entries?.length) return entries[entries.length - 1].tokenIndex;
      }
      cur = walker.previousNode();
    }
  } else {
    const targetChild = node.childNodes[offset] ?? node;
    walker.currentNode = targetChild;
    let cur: Node | null = walker.currentNode;
    while (cur) {
      if (cur.nodeType === Node.TEXT_NODE) {
        const entries = textNodeMap.get(cur as Text);
        if (entries?.length) return entries[0].tokenIndex;
      }
      cur = walker.nextNode();
    }
  }
  return null;
}

function getWrapperSignature(tok: Token, skipCitations: boolean): string {
  const fmt = tok.flags & FORMAT_WRAPPER_MASK;
  const dimCit = skipCitations && (tok.flags & TokenFlag.Citation) !== 0 ? 1 : 0;
  return `${fmt}|${tok.linkUrl ?? ''}|${tok.footnoteId ?? ''}|${dimCit}`;
}

function buildWrapperElement(tok: Token, skipCitations: boolean): HTMLElement | null {
  let root: HTMLElement | null = null;
  let leaf: HTMLElement | null = null;

  const pushLayer = (el: HTMLElement) => {
    if (!root) {
      root = el;
      leaf = el;
    } else {
      leaf!.appendChild(el);
      leaf = el;
    }
  };

  if (tok.footnoteId) {
    const sup = document.createElement('sup');
    sup.className = 'nova-footnote-ref';
    sup.setAttribute('data-footnote-id', tok.footnoteId);
    sup.tabIndex = 0;
    pushLayer(sup);
  } else if (tok.linkUrl && safeLinkUrl(tok.linkUrl)) {
    const a = document.createElement('a');
    a.className = 'nova-prose-link';
    a.href = safeLinkUrl(tok.linkUrl)!;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    pushLayer(a);
  }

  if (skipCitations && (tok.flags & TokenFlag.Citation) !== 0) {
    const span = document.createElement('span');
    span.className = 'nova-citation-skipped';
    pushLayer(span);
  }

  if (tok.flags & TokenFlag.Code) {
    pushLayer(document.createElement('code'));
  }
  if (tok.flags & TokenFlag.Bold) {
    pushLayer(document.createElement('strong'));
  }
  if (tok.flags & TokenFlag.Italic) {
    pushLayer(document.createElement('em'));
  }
  if (tok.flags & TokenFlag.Strike) {
    pushLayer(document.createElement('del'));
  }
  if ((tok.flags & TokenFlag.Sup) && !tok.footnoteId) {
    pushLayer(document.createElement('sup'));
  }
  if (tok.flags & TokenFlag.Sub) {
    pushLayer(document.createElement('sub'));
  }

  if (!root || !leaf) return null;
  (root as HTMLElement & { __leaf?: HTMLElement }).__leaf = leaf;
  return root;
}

/** @param strength Share of the word set in bold, in percent */
function splitBionicParts(text: string, strength: number): { head: string; tail: string } | null {
  if (!HAS_ALNUM_RE.test(text)) return null;
  const segments: Array<{ segment: string; index: number }> = [];
  for (const item of graphemeSegmenter.segment(text)) {
    segments.push({ segment: item.segment, index: item.index });
  }
  if (segments.length === 0) return null;
  const boldCount = Math.ceil((segments.length * strength) / 100);
  const splitOffset = boldCount < segments.length ? segments[boldCount].index : text.length;
  return {
    head: text.slice(0, splitOffset),
    tail: text.slice(splitOffset),
  };
}

const CITE_PUNCT_ONLY_RE = /^[\s()[\];,.:\u2013\u2014-]+$/;
const CITE_TRAILING_RE = /^[.,;:!?\u2026"'\u201D\u2019]*$/;

interface CitationRun {
  /** Last token index (inclusive) consumed by the run */
  end: number;
  /** Visible word text before an attached citation, e.g. "result" in "result[12]" */
  prefixText: string | null;
  citeText: string;
  trailing: string;
  count: number;
}

function isCollapsibleCitation(tok: Token): boolean {
  return (tok.flags & TokenFlag.Citation) !== 0 && !tok.footnoteId;
}

function bracketBalance(text: string): number {
  let d = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[') d++;
    else if (ch === ')' || ch === ']') d--;
  }
  return d;
}

function countCitationSources(citeText: string): number {
  const inner = citeText.trim().replace(/^[([]+/, '').replace(/[)\]]+$/, '').trim();
  const segs = inner.split(/\s*;\s*/).filter((x) => /[\p{L}\p{N}]/u.test(x));
  if (segs.length === 1 && /^[\d\s,\u2013\u2014-]+$/.test(inner)) {
    return inner.split(',').length + (/[\u2013\u2014-]/.test(inner) ? 1 : 0);
  }
  return Math.max(1, segs.length);
}

/**
 * When citations are hidden, a citation (plus stray brackets / semicolons around
 * it) collapses into one superscript marker instead of leaving "( ; ; )" residue.
 */
function detectCitationRun(tokens: Token[], i: number, end: number): CitationRun | null {
  const tok = tokens[i];
  let prefixText: string | null = null;
  let head: string;

  if (isCollapsibleCitation(tok)) {
    head = tok.raw;
  } else if (
    tok.strippedDisplay !== null &&
    !tok.footnoteId &&
    /[([]/.test(tok.raw) &&
    tok.raw.search(/[([]/) > 0
  ) {
    const b = tok.raw.search(/[([]/);
    prefixText = tok.raw.slice(0, b);
    head = tok.raw.slice(b);
  } else if (CITE_PUNCT_ONLY_RE.test(tok.raw) && i + 1 < end && isCollapsibleCitation(tokens[i + 1])) {
    head = tok.raw;
  } else {
    return null;
  }

  const parts = [head];
  let j = i;
  while (j + 1 < end) {
    const nx = tokens[j + 1];
    if (isCollapsibleCitation(nx)) {
      parts.push(nx.raw);
      j++;
      continue;
    }
    if (CITE_PUNCT_ONLY_RE.test(nx.raw)) {
      if (j + 2 < end && isCollapsibleCitation(tokens[j + 2])) {
        parts.push(nx.raw);
        j++;
        continue;
      }
      if (/^[)\]]/.test(nx.raw.trim()) && bracketBalance(parts.join(' ')) > 0) {
        parts.push(nx.raw);
        j++;
      }
    }
    break;
  }

  const combined = parts.join(' ');
  const lastClose = Math.max(combined.lastIndexOf(')'), combined.lastIndexOf(']'));
  let citeText = combined;
  let trailing = '';
  if (lastClose >= 0 && CITE_TRAILING_RE.test(combined.slice(lastClose + 1))) {
    citeText = combined.slice(0, lastClose + 1);
    trailing = combined.slice(lastClose + 1);
  } else if (prefixText !== null) {
    return null;
  }
  if (!/[\p{L}\p{N}]/u.test(citeText)) return null;

  return { end: j, prefixText, citeText, trailing, count: countCitationSources(citeText) };
}

function renderTokenBlockDom(
  container: HTMLElement,
  doc: NovaDocument,
  block: Extract<
    Block,
    { type: 'heading' | 'paragraph' | 'blockquote' | 'callout' | 'list-item' }
  >,
  bionicMode: boolean,
  bionicStrength: number,
  skipCitations: boolean,
  citationMarker: CitationMarkerStyle,
  tokenAnchors: Array<TokenDomAnchor | null>,
  textNodeMap: WeakMap<Text, TextNodeTokenEntry[]>,
): void {
  container.textContent = '';

  if (block.startToken >= block.endToken) {
    const fallback = block.inlines.map((s) => s.text).join('');
    if (fallback) {
      container.appendChild(document.createTextNode(fallback));
    }
    return;
  }

  const fragment = document.createDocumentFragment();
  let activeSignature = '';
  let activeContainer: Node = fragment;
  let activeTextNode: Text | null = null;
  let activeEntries: TextNodeTokenEntry[] = [];

  const flushActiveText = () => {
    if (activeTextNode && activeEntries.length > 0) {
      textNodeMap.set(activeTextNode, activeEntries);
    }
    activeTextNode = null;
    activeEntries = [];
  };

  const appendTextToCurrent = (text: string, tokenIndex: number | null) => {
    if (!text) return;
    if (!activeTextNode) {
      activeTextNode = document.createTextNode(text);
      activeEntries = [];
      activeContainer.appendChild(activeTextNode);
      if (tokenIndex !== null) {
        activeEntries.push({ start: 0, end: text.length, tokenIndex });
        tokenAnchors[tokenIndex] = {
          startNode: activeTextNode,
          startOffset: 0,
          endNode: activeTextNode,
          endOffset: text.length,
        };
      }
    } else {
      const start = activeTextNode.data.length;
      activeTextNode.data += text;
      const end = activeTextNode.data.length;
      if (tokenIndex !== null) {
        activeEntries.push({ start, end, tokenIndex });
        tokenAnchors[tokenIndex] = {
          startNode: activeTextNode,
          startOffset: start,
          endNode: activeTextNode,
          endOffset: end,
        };
      }
    }
  };

  const end = Math.min(block.endToken, doc.tokens.length);
  for (let i = block.startToken; i < end; i++) {
    const tok = doc.tokens[i];
    const needsSpace = i > block.startToken && tok.continuation === null;

    if (skipCitations) {
      const run = detectCitationRun(doc.tokens, i, end);
      if (run) {
        flushActiveText();
        activeContainer = fragment;
        activeSignature = '';

        if (run.prefixText) {
          if (needsSpace) fragment.appendChild(document.createTextNode(' '));
          const pNode = document.createTextNode(run.prefixText);
          fragment.appendChild(pNode);
          textNodeMap.set(pNode, [{ start: 0, end: run.prefixText.length, tokenIndex: tok.index }]);
          tokenAnchors[tok.index] = {
            startNode: pNode,
            startOffset: 0,
            endNode: pNode,
            endOffset: run.prefixText.length,
          };
        }

        const [one, many] = CITATION_MARKER_GLYPHS[citationMarker] ?? CITATION_MARKER_GLYPHS.src;
        const glyph = run.count > 1 ? many : one;
        const sup = document.createElement('sup');
        sup.className = 'nova-cite-marker';
        sup.setAttribute('data-cite-text', run.citeText);
        sup.setAttribute('data-cite-count', String(run.count));
        sup.setAttribute('data-cite-style', citationMarker);
        sup.setAttribute('aria-label', run.count > 1 ? `${run.count} sources` : '1 source');
        sup.tabIndex = 0;
        const markerNode = document.createTextNode(glyph);
        sup.appendChild(markerNode);
        fragment.appendChild(sup);
        for (let k = run.prefixText ? i + 1 : i; k <= run.end; k++) {
          tokenAnchors[k] = {
            startNode: markerNode,
            startOffset: 0,
            endNode: markerNode,
            endOffset: glyph.length,
          };
        }

        if (run.trailing) {
          const tNode = document.createTextNode(run.trailing);
          fragment.appendChild(tNode);
          textNodeMap.set(tNode, [{ start: 0, end: run.trailing.length, tokenIndex: run.end }]);
        }

        i = run.end;
        continue;
      }
    }

    // Inline formula: render the MathML in place of its linear text
    if (tok.flags & TokenFlag.Math) {
      const parts = splitMathToken(tok.raw, doc.math);
      const mathEl = parts ? buildMathElement(parts.mathMl) : null;
      if (parts && mathEl) {
        flushActiveText();
        activeContainer = fragment;
        activeSignature = '';
        if (needsSpace) fragment.appendChild(document.createTextNode(' '));
        const textNodes: Text[] = [];
        if (parts.prefix) {
          const n = document.createTextNode(parts.prefix);
          fragment.appendChild(n);
          textNodes.push(n);
        }
        const span = document.createElement('span');
        span.className = 'nova-math-inline';
        span.appendChild(mathEl);
        fragment.appendChild(span);
        const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
          if (n.data.length > 0) textNodes.push(n);
        }
        if (parts.suffix) {
          const n = document.createTextNode(parts.suffix);
          fragment.appendChild(n);
          textNodes.push(n);
        }
        for (const n of textNodes) {
          textNodeMap.set(n, [{ start: 0, end: n.data.length, tokenIndex: tok.index }]);
        }
        if (textNodes.length > 0) {
          const last = textNodes[textNodes.length - 1];
          tokenAnchors[tok.index] = {
            startNode: textNodes[0],
            startOffset: 0,
            endNode: last,
            endOffset: last.data.length,
          };
        }
        continue;
      }
    }

    const sig = getWrapperSignature(tok, skipCitations);
    const rawText = tok.raw;
    const hasAttachedFootnote =
      Boolean(tok.footnoteId) &&
      tok.strippedDisplay !== null &&
      rawText.length > tok.strippedDisplay.length &&
      rawText.startsWith(tok.strippedDisplay);

    if (hasAttachedFootnote) {
      // Builds its own wrappers below (word, then the mark); a wrapper made here would
      // be left behind as an empty, focusable footnote mark
    } else if (sig !== activeSignature) {
      flushActiveText();
      // Place separating space outside wrappers so styling doesn't bleed into whitespace
      if (needsSpace) {
        const spaceNode = document.createTextNode(' ');
        fragment.appendChild(spaceNode);
      }

      const wrapper = buildWrapperElement(tok, skipCitations);
      if (wrapper) {
        fragment.appendChild(wrapper);
        activeContainer = (wrapper as HTMLElement & { __leaf?: HTMLElement }).__leaf ?? wrapper;
      } else {
        activeContainer = fragment;
      }
      activeSignature = sig;
    } else if (needsSpace) {
      appendTextToCurrent(' ', null);
    }

    if (hasAttachedFootnote && tok.strippedDisplay && tok.footnoteId) {
      flushActiveText();
      // Reset activeContainer to base formatting (without footnote sup) for the base word
      const baseTok: Token = {
        ...tok,
        footnoteId: null,
        flags: tok.flags & ~TokenFlag.Sup,
      };
      const baseSig = getWrapperSignature(baseTok, skipCitations);
      if (baseSig !== activeSignature) {
        if (needsSpace) {
          fragment.appendChild(document.createTextNode(' '));
        }
        const baseWrapper = buildWrapperElement(baseTok, skipCitations);
        if (baseWrapper) {
          fragment.appendChild(baseWrapper);
          activeContainer = (baseWrapper as HTMLElement & { __leaf?: HTMLElement }).__leaf ?? baseWrapper;
        } else {
          activeContainer = fragment;
        }
        activeSignature = baseSig;
      } else if (needsSpace) {
        activeContainer.appendChild(document.createTextNode(' '));
      }

      const baseText = tok.strippedDisplay;
      const supText = rawText.slice(baseText.length);
      let firstNode: Text | null = null;
      let firstOffset = 0;

      const applyBionic = bionicMode && (tok.flags & TokenFlag.Code) === 0;
      const bionicParts = applyBionic ? splitBionicParts(baseText, bionicStrength) : null;
      if (bionicParts && bionicParts.head.length > 0) {
        const b = document.createElement('b');
        b.className = 'nova-bionic';
        const headNode = document.createTextNode(bionicParts.head);
        b.appendChild(headNode);
        activeContainer.appendChild(b);
        textNodeMap.set(headNode, [
          { start: 0, end: bionicParts.head.length, tokenIndex: tok.index },
        ]);
        firstNode = headNode;
        firstOffset = 0;

        if (bionicParts.tail.length > 0) {
          const tailNode = document.createTextNode(bionicParts.tail);
          activeContainer.appendChild(tailNode);
          textNodeMap.set(tailNode, [
            { start: 0, end: bionicParts.tail.length, tokenIndex: tok.index },
          ]);
        }
      } else {
        const baseNode = document.createTextNode(baseText);
        activeContainer.appendChild(baseNode);
        textNodeMap.set(baseNode, [{ start: 0, end: baseText.length, tokenIndex: tok.index }]);
        firstNode = baseNode;
        firstOffset = 0;
      }

      const supEl = document.createElement('sup');
      supEl.className = skipCitations
        ? 'nova-footnote-ref nova-citation-skipped'
        : 'nova-footnote-ref';
      supEl.setAttribute('data-footnote-id', tok.footnoteId);
      supEl.tabIndex = 0;
      const supNode = document.createTextNode(supText);
      supEl.appendChild(supNode);
      fragment.appendChild(supEl);
      textNodeMap.set(supNode, [{ start: 0, end: supText.length, tokenIndex: tok.index }]);

      if (firstNode) {
        tokenAnchors[tok.index] = {
          startNode: firstNode,
          startOffset: firstOffset,
          endNode: supNode,
          endOffset: supText.length,
        };
      }
      activeContainer = fragment;
      activeSignature = '';
      continue;
    }

    const applyBionic = bionicMode && (tok.flags & TokenFlag.Code) === 0;
    const bionicParts = applyBionic ? splitBionicParts(rawText, bionicStrength) : null;

    if (bionicParts && bionicParts.head.length > 0) {
      flushActiveText();
      const b = document.createElement('b');
      b.className = 'nova-bionic';
      const headNode = document.createTextNode(bionicParts.head);
      b.appendChild(headNode);
      activeContainer.appendChild(b);
      textNodeMap.set(headNode, [
        { start: 0, end: bionicParts.head.length, tokenIndex: tok.index },
      ]);

      if (bionicParts.tail.length > 0) {
        const tailNode = document.createTextNode(bionicParts.tail);
        activeContainer.appendChild(tailNode);
        activeTextNode = tailNode;
        activeEntries = [{ start: 0, end: bionicParts.tail.length, tokenIndex: tok.index }];
        tokenAnchors[tok.index] = {
          startNode: headNode,
          startOffset: 0,
          endNode: tailNode,
          endOffset: bionicParts.tail.length,
        };
      } else {
        tokenAnchors[tok.index] = {
          startNode: headNode,
          startOffset: 0,
          endNode: headNode,
          endOffset: bionicParts.head.length,
        };
      }
    } else {
      appendTextToCurrent(rawText, tok.index);
    }
  }

  flushActiveText();
  container.appendChild(fragment);
}

interface TextBlockProps {
  doc: NovaDocument;
  block: Extract<
    Block,
    { type: 'heading' | 'paragraph' | 'blockquote' | 'callout' | 'list-item' }
  >;
  isActiveBlock: boolean;
  bionicMode: boolean;
  bionicStrength: number;
  skipCitations: boolean;
  citationMarker: CitationMarkerStyle;
  tokenAnchorsRef: { current: Array<TokenDomAnchor | null> };
  textNodeMapRef: { current: WeakMap<Text, TextNodeTokenEntry[]> };
  onBlockBuilt: () => void;
}

function ProseTextBlock({
  doc,
  block,
  isActiveBlock,
  bionicMode,
  bionicStrength,
  skipCitations,
  citationMarker,
  tokenAnchorsRef,
  textNodeMapRef,
  onBlockBuilt,
}: TextBlockProps) {
  const elRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return;
    renderTokenBlockDom(
      el,
      doc,
      block,
      bionicMode,
      bionicStrength,
      skipCitations,
      citationMarker,
      tokenAnchorsRef.current,
      textNodeMapRef.current,
    );
    onBlockBuilt();
  }, [doc, block, bionicMode, bionicStrength, skipCitations, citationMarker]);

  const activeAttr = isActiveBlock ? 'true' : undefined;

  if (block.type === 'heading') {
    const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return (
      <Tag
        ref={(node: HTMLHeadingElement | null) => {
          elRef.current = node;
        }}
        class={`nova-prose-heading nova-prose-h${block.level}`}
        data-block-id={block.id}
        data-active-block={activeAttr}
      />
    );
  }

  if (block.type === 'blockquote') {
    return (
      <blockquote
        ref={(node: HTMLQuoteElement | null) => {
          elRef.current = node;
        }}
        class="nova-prose-blockquote"
        data-block-id={block.id}
        data-active-block={activeAttr}
      />
    );
  }

  if (block.type === 'callout') {
    return (
      <aside
        class="nova-callout"
        data-block-id={block.id}
        data-callout-kind={block.calloutKind}
        data-active-block={activeAttr}
      >
        {block.calloutKind && <div class="nova-callout-label">{block.calloutKind}</div>}
        <div
          ref={(node: HTMLDivElement | null) => {
            elRef.current = node;
          }}
          class="nova-callout-body"
        />
      </aside>
    );
  }

  if (block.type === 'list-item') {
    return (
      <div
        class="nova-list-item"
        data-block-id={block.id}
        data-active-block={activeAttr}
        style={{ paddingLeft: `${block.depth * 1.35}em` }}
      >
        <span class="nova-list-marker" aria-hidden="true">
          {block.ordered ? `${block.index}.` : '•'}
        </span>
        <span
          ref={(node: HTMLSpanElement | null) => {
            elRef.current = node;
          }}
          class="nova-list-content"
        />
      </div>
    );
  }

  return (
    <p
      ref={(node: HTMLParagraphElement | null) => {
        elRef.current = node;
      }}
      class="nova-prose-p"
      data-block-id={block.id}
      data-active-block={activeAttr}
    />
  );
}

function formatReadTime(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return '< 1 min read';
  const mins = Math.round(totalSec / 60);
  return `${mins} min read`;
}

function buildRangeFromTokens(
  anchors: Array<TokenDomAnchor | null>,
  startToken: number,
  endTokenInclusive: number,
): Range | null {
  if (anchors.length === 0) return null;
  const lo = Math.max(0, startToken);
  const hi = Math.min(anchors.length - 1, endTokenInclusive);
  if (lo > hi) return null;

  let first: TokenDomAnchor | null = null;
  for (let i = lo; i <= hi; i++) {
    if (anchors[i]) {
      first = anchors[i];
      break;
    }
  }
  if (!first) return null;

  let last: TokenDomAnchor | null = null;
  for (let i = hi; i >= lo; i--) {
    if (anchors[i]) {
      last = anchors[i];
      break;
    }
  }
  if (!last) return null;

  try {
    const range = document.createRange();
    range.setStart(first.startNode, first.startOffset);
    range.setEnd(last.endNode, last.endOffset);
    return range;
  } catch {
    return null;
  }
}

/** A range over the end marker's label, for the line focus band */
function endMarkerRange(marker: HTMLElement | null): Range | null {
  const label = marker?.querySelector('.nova-prose-end-label');
  const text = label?.firstChild;
  if (!marker || !text || !marker.isConnected) return null;
  const range = document.createRange();
  range.selectNodeContents(label!);
  return range;
}

/** Soft full-width band behind the visual line containing `range`. */
function paintLineFocus(
  band: HTMLDivElement | null,
  article: HTMLElement | null,
  range: Range | null,
  forceSnap = false,
): void {
  if (!band) return;
  const r = range ? Array.from(range.getClientRects()).find((x) => x.width > 0 && x.height > 0) : undefined;
  if (!r || !article) {
    band.style.opacity = '0';
    band.dataset.shown = '';
    return;
  }
  const base = article.getBoundingClientRect();
  const lineEl = range!.startContainer.parentElement?.closest<HTMLElement>('[data-block-id]') ?? null;
  const lh = lineEl ? parseFloat(getComputedStyle(lineEl).lineHeight) : NaN;
  const h = Number.isFinite(lh) && lh > 0 ? lh : r.height * 1.5;
  const top = r.top - base.top + r.height / 2 - h / 2;
  const firstShow = band.dataset.shown !== '1' || forceSnap;
  if (firstShow) band.classList.add('is-snap');
  band.style.opacity = '1';
  band.style.height = `${h}px`;
  band.style.transform = `translateY(${top}px)`;
  band.dataset.shown = '1';
  if (firstShow) {
    void band.offsetWidth;
    band.classList.remove('is-snap');
  }
}

type PillLayer = HTMLDivElement & { __srcBlock?: Element | null; __srcVersion?: number; __shown?: boolean };

function hidePills(layer: PillLayer): void {
  for (const child of Array.from(layer.children)) (child as HTMLElement).style.opacity = '0';
  layer.__shown = false;
}

/**
 * Active-word pill drawn ABOVE the text as a mask: a red rounded window holding a
 * white copy of the active block. While the pill glides, the copy counter-moves
 * with identical timing, so only the glyphs under the red turn white.
 */
function paintWordPills(
  rawLayer: HTMLDivElement | null,
  article: HTMLElement | null,
  range: Range | null,
  version: number,
): void {
  const layer = rawLayer as PillLayer | null;
  if (!layer) return;
  if (!range || !article) {
    hidePills(layer);
    return;
  }
  const blockEl = (range.startContainer.parentElement ?? null)?.closest<HTMLElement>('[data-block-id]') ?? null;
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  if (!blockEl || rects.length === 0) {
    hidePills(layer);
    return;
  }

  const base = article.getBoundingClientRect();
  const blockRect = blockEl.getBoundingClientRect();
  const bx = blockRect.left - base.left;
  const by = blockRect.top - base.top;

  const sourceChanged = layer.__srcBlock !== blockEl || layer.__srcVersion !== version;
  // Snap (no glide) on first show, when jumping to another block, and on reflow redraws
  const snap = !layer.__shown || layer.__srcBlock !== blockEl || version < 0;
  layer.__srcBlock = blockEl;
  layer.__srcVersion = version;
  layer.__shown = true;

  while (layer.children.length < rects.length) {
    const pill = document.createElement('div');
    pill.className = 'nova-word-pill';
    const ink = document.createElement('div');
    ink.className = 'nova-word-pill-ink';
    (ink as HTMLElement & { inert: boolean }).inert = true;
    pill.appendChild(ink);
    layer.appendChild(pill);
  }

  Array.from(layer.children).forEach((child, i) => {
    const pill = child as HTMLElement;
    const ink = pill.firstElementChild as HTMLElement;
    const r = rects[i];
    if (!r) {
      pill.style.opacity = '0';
      return;
    }
    if (sourceChanged || ink.childElementCount === 0) {
      const clone = blockEl.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-block-id');
      clone.removeAttribute('data-active-block');
      clone.style.position = 'absolute';
      clone.style.left = '0';
      clone.style.top = '0';
      clone.style.margin = '0';
      clone.style.width = `${blockRect.width}px`;
      ink.replaceChildren(clone);
    }

    const padX = 2.5;
    const padY = 0.5;
    const px = r.left - base.left - padX;
    const py = r.top - base.top - padY;
    if (snap) pill.classList.add('is-snap');
    pill.style.opacity = '1';
    pill.style.width = `${r.width + padX * 2}px`;
    pill.style.height = `${r.height + padY * 2}px`;
    pill.style.transform = `translate(${px}px, ${py}px)`;
    ink.style.transform = `translate(${bx - px}px, ${by - py}px)`;
    if (snap) {
      void pill.offsetWidth; // commit final position before re-enabling transitions
      pill.classList.remove('is-snap');
    }
  });
}

export function ProseStage({
  engine,
  rootNode,
  onContextMenuRequest,
  onLineNavChange,
  handleRef,
  compactStrip,
}: ProseStageProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const tokenAnchorsRef = useRef<Array<TokenDomAnchor | null>>([]);
  const textNodeMapRef = useRef<WeakMap<Text, TextNodeTokenEntry[]>>(new WeakMap());
  const builtDocIdRef = useRef<string | null>(null);
  const lastLineTopRef = useRef<number | null>(null);
  const detachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wordPillLayerRef = useRef<HTMLDivElement | null>(null);
  const lineFocusRef = useRef<HTMLDivElement | null>(null);
  /** Redraws pill + line band from the last computed ranges (after a reflow) */
  const repaintOverlaysRef = useRef<() => void>(() => {});
  /** Token this stage just moved to itself (click / arrows): don't auto-reveal it */
  const selfSeekTargetRef = useRef<number | null>(null);

  const [domVersion, setDomVersion] = useState(0);
  const [layoutVersion, setLayoutVersion] = useState(0);
  // Reader: the line focus sits on the end marker after the main text (not on a token)
  const [atEnd, setAtEnd] = useState(false);
  const atEndRef = useRef(false);
  atEndRef.current = atEnd;
  const endMarkerRef = useRef<HTMLDivElement | null>(null);
  const [edgeNear, setEdgeNear] = useState<'left' | 'right' | null>(null);
  const [lineChip, setLineChip] = useState<'above' | 'below' | null>(null);
  /**
   * After a view-only jump (link, search, outline…) the passive reading position stays
   * where it was until you scroll or move the line yourself.
   */
  const readingFrozenRef = useRef(false);
  /** Last engine view request this stage handled (requests made before mount are ignored) */
  const lastViewSeqRef = useRef<number>(engine.viewRequest.value?.seq ?? 0);
  /** A request whose target is not rendered yet (its section is still expanding) */
  const pendingViewRef = useRef<ViewRequest | null>(null);
  const peekFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpToLineRef = useRef<() => void>(() => {});
  const [edgeDragging, setEdgeDragging] = useState(false);
  const edgeDragRef = useRef<{
    side: 'left' | 'right';
    startX: number;
    startWidth: number;
    pxPerCh: number;
    lastCh: number;
    /** Token kept at a fixed screen position while the text reflows */
    anchorToken: number | null;
    anchorY: number;
  } | null>(null);
  const [copiedBlockId, setCopiedBlockId] = useState<number | null>(null);
  const [autoScrollDetached, setAutoScrollDetached] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);

  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;
  const mode = engine.mode.value;
  const currentIndex = engine.currentIndex.value;
  const activeChunk = engine.activeChunk.value;
  const activeBlock = engine.activeBlock.value;
  const userHighlights = engine.highlights.value;
  const totalMs = engine.totalMs.value;
  const hiddenSections = engine.hiddenSections.value;
  const canGoBack = engine.backStack.value.length > 0;
  const search = searchState.value;

  if (doc && builtDocIdRef.current !== doc.id) {
    builtDocIdRef.current = doc.id;
    tokenAnchorsRef.current = new Array(doc.tokens.length).fill(null);
    textNodeMapRef.current = new WeakMap();
    lastLineTopRef.current = null;
  } else if (!doc) {
    builtDocIdRef.current = null;
    tokenAnchorsRef.current = [];
  }

  const handleBlockBuilt = () => {
    setDomVersion((v) => v + 1);
  };

  // Cleanup CSS.highlights and timers on unmount
  useEffect(() => {
    return () => {
      if (detachTimerRef.current !== null) {
        clearTimeout(detachTimerRef.current);
      }
      if (peekFlashTimerRef.current !== null) clearTimeout(peekFlashTimerRef.current);
      const registry = getHighlightRegistry();
      if (registry) {
        registry.delete('nova-active-word');
        registry.delete('nova-active-sentence');
        registry.delete('nova-user-highlights');
        registry.delete('nova-search-hit');
        registry.delete('nova-search-active');
        registry.delete('nova-peek-target');
        for (const name of ASIDE_HIGHLIGHTS) registry.delete(name);
      }
    };
  }, []);

  // Keep your place across typography reflows (text size keys, font, line height,
  // width presets). The stage sets its own typography variables (see stageStyle), so
  // the reflow happens in THIS component's commit: measure the anchor line during
  // render (old layout), then restore its screen position in a layout effect.
  const reflowAnchorRef = useRef<{ token: number; y: number } | null>(null);
  // Everything that reflows the text, including what rebuilds the blocks (bionic, citations)
  const typoSignature = [
    settings.proseFontSize,
    settings.proseLineHeight,
    settings.fontFamily,
    settings.proseMeasureCh,
    settings.bionicMode,
    settings.bionicMode ? settings.bionicStrength : 0,
    settings.skipCitations,
    settings.skipCitations ? settings.citationMarker : '',
    settings.letterSpacingEm,
    settings.wordSpacingEm,
    // Expanding / collapsing a back-matter section above the view must not move it
    hiddenSections.map((s) => s.id).join(','),
  ].join('|');
  const typoSigRef = useRef(typoSignature);
  useLayoutEffect(() => {
    const a = reflowAnchorRef.current;
    reflowAnchorRef.current = null;
    const scroller = scrollerRef.current;
    if (a && scroller) {
      const r = tokenRect(a.token);
      if (r) scroller.scrollTop += r.top - a.y;
    }
    repaintOverlaysRef.current();
    setLayoutVersion((v) => v + 1);
  }, [typoSignature]);
  const stageStyle: Record<string, string> = {
    '--nova-font-active': fontStack(settings.fontFamily),
    '--nova-prose-size': `${settings.proseFontSize}px`,
    '--nova-prose-measure': `${settings.proseMeasureCh}ch`,
    '--nova-prose-lh': String(settings.proseLineHeight),
    '--nova-letter-spacing': `${settings.letterSpacingEm}em`,
    '--nova-word-spacing': `${settings.wordSpacingEm}em`,
    '--nova-line-bar-w': `${settings.lineFocusBarWidth}px`,
    // Share of the text colour kept for each aside nesting level (the rest is background)
    '--nova-aside-keep-1': `${Math.round((1 - settings.dimAsidesStrength) * 100)}%`,
    '--nova-aside-keep-2': `${Math.round((1 - Math.min(0.8, settings.dimAsidesStrength * 1.25)) * 100)}%`,
    '--nova-aside-keep-3': `${Math.round((1 - Math.min(0.85, settings.dimAsidesStrength * 1.45)) * 100)}%`,
  };

  // The edge fades stop short of the scrollbar so it keeps its full contrast
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const stage = scroller?.parentElement;
    if (!scroller || !stage) return;
    stage.style.setProperty('--nova-scrollbar-w', `${Math.max(0, scroller.offsetWidth - scroller.clientWidth)}px`);
  }, [layoutVersion, doc?.id]);

  // Re-measure the word pill when the article reflows (width drag, font size, window resize)
  useEffect(() => {
    const el = articleRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setLayoutVersion((v) => v + 1));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [doc?.id]);

  // Reset auto-scroll detach when playback stops or document changes
  useEffect(() => {
    if (!playing) {
      setAutoScrollDetached(false);
      if (detachTimerRef.current !== null) {
        clearTimeout(detachTimerRef.current);
        detachTimerRef.current = null;
      }
    }
  }, [playing, doc?.id]);

  // Synchronize CSS.highlights (active word, active sentence, user highlights)
  useLayoutEffect(() => {
    const registry = getHighlightRegistry();
    if (!registry) return;

    if (!doc || doc.tokens.length === 0) {
      registry.delete('nova-active-word');
      registry.delete('nova-active-sentence');
      registry.delete('nova-user-highlights');
      return;
    }

    const anchors = tokenAnchorsRef.current;
    const clampedIdx = Math.max(0, Math.min(doc.tokens.length - 1, currentIndex));

    // Reader ('prose') mode is self-paced: no word cursor, but the sentence wash stays
    // as a focus / "where was I" marker.
    const showCursor = mode !== 'prose';

    // 1. Active word / phrase chunk: white text via CSS.highlights, solid rounded
    //    pill drawn behind it (the Highlight API cannot round corners).
    const wordStart = activeChunk ? activeChunk.startToken : clampedIdx;
    const wordEnd = activeChunk ? Math.max(wordStart, activeChunk.endToken - 1) : clampedIdx;
    const wordRange = showCursor ? buildRangeFromTokens(anchors, wordStart, wordEnd) : null;
    if (wordRange) {
      registry.set('nova-active-word', new Highlight(wordRange));
    } else {
      registry.delete('nova-active-word');
    }
    paintWordPills(wordPillLayerRef.current, articleRef.current, wordRange, domVersion * 100000 + layoutVersion);
    const lineRange =
      mode === 'prose' && settings.showSentenceHighlight
        ? (atEnd && endMarkerRange(endMarkerRef.current)) || buildRangeFromTokens(anchors, clampedIdx, clampedIdx)
        : null;
    repaintOverlaysRef.current = () => {
      // Negative, ever-changing version forces a fresh white copy at the new font size
      paintWordPills(wordPillLayerRef.current, articleRef.current, wordRange, -performance.now());
      paintLineFocus(lineFocusRef.current, articleRef.current, lineRange, true);
    };

    // 2. Active sentence wash (word excluded so the wash doesn't tint the pill)
    const showSentence =
      settings.showSentenceHighlight &&
      mode !== 'prose' &&
      (mode === 'guided' || mode === 'split' || !playing);

    // Reader mode: a line focus band (reading ruler) instead of a sentence wash
    paintLineFocus(lineFocusRef.current, articleRef.current, lineRange);
    if (showSentence) {
      const tok = doc.tokens[clampedIdx];
      const sentId = tok.sentenceId;
      const sentStart = doc.sentenceStarts[sentId] ?? clampedIdx;
      const sentEnd =
        (sentId + 1 < doc.sentenceStarts.length ? doc.sentenceStarts[sentId + 1] : doc.tokens.length) -
        1;
      const sentRanges: Range[] = [];
      const before = wordStart > sentStart ? buildRangeFromTokens(anchors, sentStart, wordStart - 1) : null;
      const after = wordEnd < sentEnd ? buildRangeFromTokens(anchors, wordEnd + 1, sentEnd) : null;
      if (before) sentRanges.push(before);
      if (after) sentRanges.push(after);
      if (!wordRange) {
        const whole = buildRangeFromTokens(anchors, sentStart, sentEnd);
        if (whole) sentRanges.splice(0, sentRanges.length, whole);
      }
      if (sentRanges.length > 0) {
        registry.set('nova-active-sentence', new Highlight(...sentRanges));
      } else {
        registry.delete('nova-active-sentence');
      }
    } else {
      registry.delete('nova-active-sentence');
    }

    // 3. Saved user highlights
    const userRanges: Range[] = [];
    for (const hl of userHighlights) {
      const r = buildRangeFromTokens(anchors, hl.startToken, hl.endToken);
      if (r) userRanges.push(r);
    }
    if (userRanges.length > 0) {
      registry.set('nova-user-highlights', new Highlight(...userRanges));
    } else {
      registry.delete('nova-user-highlights');
    }
  }, [
    doc,
    currentIndex,
    activeChunk,
    settings.showSentenceHighlight,
    mode,
    playing,
    userHighlights,
    domVersion,
    layoutVersion,
    atEnd,
  ]);

  // Any move of the cursor itself takes the line focus off the end marker
  useEffect(() => {
    setAtEnd(false);
  }, [currentIndex, doc?.id, mode]);

  // Dim asides: text in parentheses / quotes / dash asides greyed out, by nesting level.
  // Colour only (CSS highlights), so toggling never reflows; the word pill's white copy
  // sits above, so the active word is never dimmed.
  const asideTargetsKey = settings.dimAsides ? settings.dimAsidesTargets.join(',') : '';
  const asideRunsMemo = useMemo(() => {
    if (!doc || !asideTargetsKey) return [];
    const targets = new Set(asideTargetsKey.split(',') as AsideKind[]);
    return asideRuns(doc.tokens, 0, doc.tokens.length, targets, ASIDE_HIGHLIGHTS.length);
  }, [doc, asideTargetsKey]);
  useLayoutEffect(() => {
    const registry = getHighlightRegistry();
    if (!registry) return;
    const byLevel: Range[][] = ASIDE_HIGHLIGHTS.map(() => []);
    for (const run of asideRunsMemo) {
      const r = buildRangeFromTokens(tokenAnchorsRef.current, run.start, run.end);
      if (r) byLevel[run.level - 1].push(r);
    }
    ASIDE_HIGHLIGHTS.forEach((name, k) => {
      if (byLevel[k].length > 0) {
        const hl = new Highlight(...byLevel[k]);
        hl.priority = -1;
        registry.set(name, hl);
      } else registry.delete(name);
    });
  }, [asideRunsMemo, domVersion, hiddenSections]);

  // Sections marked unread: a quiet tag beside the heading (an attribute; drawn in the
  // gutter by CSS, so marking never reflows the text)
  const unreadMarks = engine.unreadSections.value;
  useLayoutEffect(() => {
    const article = articleRef.current;
    if (!article || !doc) return;
    for (const el of Array.from(article.querySelectorAll<HTMLElement>('[data-nova-unread]'))) {
      delete el.dataset.novaUnread;
    }
    for (const h of doc.headings) {
      if (!unreadMarks.has(h.startToken)) continue;
      const el = article.querySelector<HTMLElement>(`[data-block-id="${h.blockId}"]`);
      if (el) el.dataset.novaUnread = 'true';
    }
  }, [doc, unreadMarks, domVersion, hiddenSections]);

  // Search matches (the search stream owns the query and hits; the stage paints them)
  useLayoutEffect(() => {
    const registry = getHighlightRegistry();
    if (!registry) return;
    if (compactStrip || !doc || !search.open || search.hits.length === 0) {
      registry.delete('nova-search-hit');
      registry.delete('nova-search-active');
      return;
    }
    const rangesFor = (hit: (typeof search.hits)[number]): Range[] => {
      if (hit.kind === 'text' || hit.kind === 'footnote') {
        const r = buildRangeFromTokens(tokenAnchorsRef.current, hit.startToken, hit.endToken);
        return r ? [r] : [];
      }
      return stageHandleRef.current.rangesInBlock(hit.blockId, hit.snippet.match);
    };
    const MAX_PAINTED = 600;
    const all: Range[] = [];
    for (const hit of search.hits.slice(0, MAX_PAINTED)) all.push(...rangesFor(hit));
    if (all.length > 0) registry.set('nova-search-hit', new Highlight(...all));
    else registry.delete('nova-search-hit');
    const active = search.hits[search.active];
    const activeRanges = active ? rangesFor(active) : [];
    if (activeRanges.length > 0) registry.set('nova-search-active', new Highlight(...activeRanges));
    else registry.delete('nova-search-active');
  }, [doc, search, compactStrip, domVersion, layoutVersion, hiddenSections]);

  const scrollToActiveBand = (forceImmediate = false) => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc || doc.tokens.length === 0) return;

    const clampedIdx = Math.max(0, Math.min(doc.tokens.length - 1, currentIndex));
    const startTok = activeChunk ? activeChunk.startToken : clampedIdx;
    const endTok = activeChunk ? Math.max(startTok, activeChunk.endToken - 1) : clampedIdx;

    let targetRect: DOMRect | null = null;
    const range = buildRangeFromTokens(tokenAnchorsRef.current, startTok, endTok);
    if (range) {
      const rects = range.getClientRects();
      targetRect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
    } else if (activeBlock) {
      const blockEl = articleRef.current?.querySelector(`[data-block-id="${activeBlock.id}"]`);
      if (blockEl) targetRect = blockEl.getBoundingClientRect();
    }

    if (!targetRect || (targetRect.width === 0 && targetRect.height === 0)) return;

    const scrollerRect = scroller.getBoundingClientRect();
    if (scrollerRect.height <= 0) return;

    // Document-relative line top inside scroller prevents scroll feedback from perturbing line detection
    const lineTop = targetRect.top - scrollerRect.top + scroller.scrollTop;
    if (!forceImmediate && lastLineTopRef.current !== null && Math.abs(lineTop - lastLineTopRef.current) < 8) {
      return;
    }
    lastLineTopRef.current = lineTop;

    const relY = targetRect.top - scrollerRect.top;
    const h = scrollerRect.height;

    const bandMin = compactStrip ? h * 0.36 : h * 0.34;
    const bandMax = compactStrip ? h * 0.54 : h * 0.54;
    const targetOffset = compactStrip ? h * 0.45 : h * 0.42;

    if (forceImmediate || relY < bandMin || relY > bandMax) {
      const nextTop = Math.max(0, scroller.scrollTop + (relY - targetOffset));
      scroller.scrollTo({
        top: nextTop,
        behavior: forceImmediate ? 'auto' : 'smooth',
      });
    }
  };

  // Initial / document-load positioning
  useLayoutEffect(() => {
    if (!doc) return;
    lastLineTopRef.current = null;
    scrollToActiveBand(true);
  }, [doc?.id, compactStrip]);

  // Calm reading-band auto-scroll: only while the text is being paced (or in the Split strip)
  useEffect(() => {
    if (!doc || autoScrollDetached) return;
    if (playing || compactStrip) {
      scrollToActiveBand(false);
    }
  }, [currentIndex, doc?.id, playing, compactStrip, mode, autoScrollDetached, domVersion]);

  // Without auto-scroll (Reader mode, any paused prose incl. Guided), jumps made elsewhere
  // (outline, progress bar, palette, paragraph keys) still need to bring the target into
  // view when it is off screen. Moves made here (clicks, line arrows) and plain scrolling
  // never trigger this.
  useEffect(() => {
    const selfTarget = selfSeekTargetRef.current;
    selfSeekTargetRef.current = null;
    if (!doc || playing || compactStrip) return;
    // selfTarget is the index the engine actually landed on (it skips hidden citations)
    if (selfTarget === currentIndex) return;
    const scroller = scrollerRef.current;
    const range = buildRangeFromTokens(tokenAnchorsRef.current, currentIndex, currentIndex);
    let r: DOMRect | undefined = range
      ? Array.from(range.getClientRects()).find((x) => x.height > 0)
      : undefined;
    if (!r) {
      // Figures / tables / math have no word to measure: use their block element
      const blockId = doc.tokens[currentIndex]?.blockId;
      r = articleRef.current
        ?.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`)
        ?.getBoundingClientRect();
    }
    if (!scroller || !r) return;
    const sRect = scroller.getBoundingClientRect();
    const margin = sRect.height * 0.1;
    if (r.top >= sRect.top + margin && r.bottom <= sRect.bottom - margin) return;
    // Guided lands where its reading band is, so pressing Play doesn't shift the page again
    const offset = sRect.height * (mode === 'guided' ? 0.42 : 0.3);
    scroller.scrollTo({
      top: Math.max(0, scroller.scrollTop + (r.top - sRect.top) - offset),
      behavior: 'smooth',
    });
  }, [currentIndex]);

  // Line focus moves and vim-style smooth scrolling (glide, half page, ends); the keys
  // themselves are resolved by the key dispatcher and arrive through the stage handle.
  const stageOpsRef = useRef<Pick<StageHandle, 'moveLine' | 'glide' | 'scrollByViewport' | 'scrollToEdge'> | null>(null);
  const handleUserScrollIntentRef = useRef<() => void>(() => {});
  /** Where the current touch began (a vertical drag from it is scrolling yourself) */
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const scrollRafRef = useRef(0);
  useEffect(() => {
    if (compactStrip || typeof window === 'undefined') return;
    const MAX_SPEED = 1150; // px/s while held
    const TAU = 0.085; // s, velocity smoothing time constant
    let dir = 0;
    let velocity = 0;
    let raf = 0;
    let lastT = 0;
    let stepTarget: number | null = null;
    let stepTimer: ReturnType<typeof setTimeout> | null = null;

    // Smooth step that accumulates on rapid presses instead of restarting from scrollTop
    const smoothStepTo = (scroller: HTMLElement, top: number) => {
      const max = scroller.scrollHeight - scroller.clientHeight;
      stepTarget = Math.max(0, Math.min(max, top));
      scroller.scrollTo({ top: stepTarget, behavior: 'smooth' });
      if (stepTimer !== null) clearTimeout(stepTimer);
      stepTimer = setTimeout(() => {
        stepTarget = null;
        stepTimer = null;
      }, 350);
    };

    const readingLineOffset = (scroller: HTMLElement) => scroller.clientHeight * 0.3;

    // ---- Reader-mode line cursor -------------------------------------------
    const firstRectOf = (t: number): DOMRect | null => {
      const range = buildRangeFromTokens(tokenAnchorsRef.current, t, t);
      if (!range) return null;
      return Array.from(range.getClientRects()).find((r) => r.width > 0 && r.height > 0) ?? null;
    };

    /** Token starting the next (dir 1) / previous (dir -1) visual line, or null. */
    const adjacentLineToken = (cur: number, dir: 1 | -1): number | null => {
      const d = engine.doc.value;
      const cr = firstRectOf(cur);
      if (!d || !cr) return null;
      const half = cr.height * 0.5;
      const LIMIT = 600;
      if (dir === 1) {
        for (let t = cur + 1; t < d.tokens.length && t <= cur + LIMIT; t++) {
          const r = firstRectOf(t);
          if (r && r.top > cr.top + half) return t;
        }
        return null;
      }
      let lineTop: number | null = null;
      let target: number | null = null;
      for (let t = cur - 1; t >= 0 && t >= cur - LIMIT; t--) {
        const r = firstRectOf(t);
        if (!r) continue;
        if (lineTop === null) {
          if (r.top < cr.top - half) {
            lineTop = r.top;
            target = t;
          }
        } else if (Math.abs(r.top - lineTop) < half) {
          target = t;
        } else {
          break;
        }
      }
      return target;
    };

    /** First token of the next / previous text block (or of the current one, going back). */
    const adjacentParagraphToken = (cur: number, dir: 1 | -1): number | null => {
      const d = engine.doc.value;
      if (!d) return null;
      const textBlocks = d.blocks.filter(
        (b): b is Extract<typeof b, { startToken: number }> => 'startToken' in b && b.endToken > b.startToken,
      );
      if (dir === 1) return textBlocks.find((b) => b.startToken > cur)?.startToken ?? null;
      const containing = textBlocks.find((b) => cur >= b.startToken && cur < b.endToken);
      if (containing && cur > containing.startToken) return containing.startToken;
      const prev = [...textBlocks].reverse().find((b) => b.startToken < cur);
      return prev?.startToken ?? null;
    };

    /**
     * Move the focus line without scrolling; the page only scrolls (minimally) when
     * the new line would leave the visible area.
     */
    const moveFocusTo = (scroller: HTMLElement, target: number | null): boolean => {
      if (target === null) return false;
      engine.seekToToken(target);
      selfSeekTargetRef.current = engine.currentIndex.value;
      const r = firstRectOf(engine.currentIndex.value);
      if (!r) return true;
      const sRect = scroller.getBoundingClientRect();
      const margin = Math.max(r.height * 2, sRect.height * 0.12);
      if (r.top < sRect.top + margin) {
        smoothStepTo(scroller, scroller.scrollTop - (sRect.top + margin - r.top));
      } else if (r.bottom > sRect.bottom - margin) {
        smoothStepTo(scroller, scroller.scrollTop + (r.bottom - (sRect.bottom - margin)));
      }
      return true;
    };

    /** Minimal scroll so `r` is inside the comfortable area (as for line moves) */
    const revealRect = (scroller: HTMLElement, r: DOMRect | null | undefined) => {
      if (!r) return;
      const sRect = scroller.getBoundingClientRect();
      const margin = Math.max(r.height * 2, sRect.height * 0.12);
      if (r.top < sRect.top + margin) {
        smoothStepTo(scroller, scroller.scrollTop - (sRect.top + margin - r.top));
      } else if (r.bottom > sRect.bottom - margin) {
        smoothStepTo(scroller, scroller.scrollTop + (r.bottom - (sRect.bottom - margin)));
      }
    };

    const paragraphTarget = (scroller: HTMLElement, dir: 1 | -1): number | null => {
      const article = articleRef.current;
      if (!article) return null;
      const sTop = scroller.getBoundingClientRect().top;
      const base = stepTarget ?? scroller.scrollTop;
      const line = base + readingLineOffset(scroller);
      const tops = Array.from(article.querySelectorAll<HTMLElement>('[data-block-id]')).map(
        (el) => el.getBoundingClientRect().top - sTop + scroller.scrollTop,
      );
      if (dir === 1) {
        const next = tops.find((t) => t > line + 4);
        return next === undefined ? null : next - readingLineOffset(scroller);
      }
      let prev: number | null = null;
      for (const t of tops) {
        if (t < line - 4) prev = t;
        else break;
      }
      return prev === null ? 0 : prev - readingLineOffset(scroller);
    };

    const tick = (now: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) {
        raf = 0;
        return;
      }
      const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016);
      lastT = now;
      const target = dir * MAX_SPEED;
      velocity += (target - velocity) * (1 - Math.exp(-dt / TAU));
      scroller.scrollTop += velocity * dt;
      if (dir === 0 && Math.abs(velocity) < 8) {
        velocity = 0;
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(tick);
    };

    const startGlide = (d: number) => {
      dir = d;
      if (!raf) {
        lastT = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };

    // The key dispatcher (ui/keys) drives these through the stage handle
    stageOpsRef.current = {
      moveLine(d, byParagraph) {
        const scroller = scrollerRef.current;
        if (!scroller) return;
        handleUserScrollIntentRef.current();
        const cur = engine.currentIndex.value;
        // Reader: one more line after the main text, the end marker
        const marker = endMarkerRef.current;
        if (engine.mode.value === 'prose' && marker) {
          const bodyEnd = engine.bodyEndToken.value;
          if (atEndRef.current) {
            if (d === -1) {
              setAtEnd(false);
              revealRect(scroller, firstRectOf(cur));
              return;
            }
            // On into whatever follows the main text, if it is open
            const hidden = engine.hiddenSections.value.some((x) => bodyEnd >= x.startToken && bodyEnd < x.endToken);
            const d0 = engine.doc.value;
            if (d0 && bodyEnd < d0.tokens.length && !hidden) moveFocusTo(scroller, bodyEnd);
            return;
          }
          if (d === 1 && cur < bodyEnd) {
            const next = byParagraph ? adjacentParagraphToken(cur, 1) : adjacentLineToken(cur, 1);
            if (next === null || next >= bodyEnd) {
              setAtEnd(true);
              revealRect(scroller, marker.getBoundingClientRect());
              engine.reachedEnd();
              return;
            }
          }
        }
        const target = byParagraph ? adjacentParagraphToken(cur, d) : adjacentLineToken(cur, d);
        if (!moveFocusTo(scroller, target)) {
          // Focus not rendered (e.g. at a figure): fall back to plain scrolling
          if (byParagraph) {
            const t = paragraphTarget(scroller, d);
            if (t !== null) smoothStepTo(scroller, t);
          } else {
            const s = engine.settings.value;
            smoothStepTo(scroller, (stepTarget ?? scroller.scrollTop) + d * s.proseFontSize * s.proseLineHeight);
          }
        }
      },
      glide(d) {
        if (d === 0) {
          dir = 0;
          return;
        }
        handleUserScrollIntentRef.current();
        startGlide(d);
      },
      scrollByViewport(fraction) {
        const scroller = scrollerRef.current;
        if (!scroller) return;
        handleUserScrollIntentRef.current();
        scroller.scrollTo({ top: scroller.scrollTop + fraction * scroller.clientHeight, behavior: 'smooth' });
      },
      scrollToEdge(edge) {
        const scroller = scrollerRef.current;
        if (!scroller) return;
        handleUserScrollIntentRef.current();
        scroller.scrollTo({ top: edge === 'top' ? 0 : scroller.scrollHeight, behavior: 'smooth' });
      },
    };

    const onBlur = () => {
      dir = 0;
    };
    window.addEventListener('blur', onBlur);
    return () => {
      stageOpsRef.current = null;
      cancelAnimationFrame(raf);
      if (stepTimer !== null) clearTimeout(stepTimer);
      window.removeEventListener('blur', onBlur);
    };
  }, [compactStrip]);

  // Edge handles: drag either side of the text block to resize line width continuously.
  const EDGE_PROXIMITY_PX = 36;
  const handleScrollerPointerMove = (e: PointerEvent) => {
    if (compactStrip || edgeDragRef.current) return;
    const article = articleRef.current;
    if (!article) return;
    const r = article.getBoundingClientRect();
    let next: 'left' | 'right' | null = null;
    if (Math.abs(e.clientX - r.left) <= EDGE_PROXIMITY_PX) next = 'left';
    else if (Math.abs(e.clientX - r.right) <= EDGE_PROXIMITY_PX) next = 'right';
    if (next !== edgeNear) setEdgeNear(next);
  };

  const tokenRect = (t: number): DOMRect | null => {
    const range = buildRangeFromTokens(tokenAnchorsRef.current, t, t);
    if (!range) return null;
    return Array.from(range.getClientRects()).find((r) => r.width > 0 && r.height > 0) ?? null;
  };

  /** Focus token if on screen, else the first token visible at the top. */
  const pickReflowAnchor = (): number | null => {
    const scroller = scrollerRef.current;
    const article = articleRef.current;
    if (!scroller || !article || !doc) return null;
    const sRect = scroller.getBoundingClientRect();
    const cur = engine.currentIndex.value;
    const cr = tokenRect(cur);
    if (cr && cr.bottom > sRect.top && cr.top < sRect.bottom) return cur;
    for (const el of Array.from(article.querySelectorAll<HTMLElement>('[data-block-id]'))) {
      if (el.getBoundingClientRect().bottom <= sRect.top) continue;
      const block = doc.blocks.find((b) => b.id === Number(el.getAttribute('data-block-id')));
      if (!block || !('startToken' in block)) continue;
      for (let t = block.startToken; t < block.endToken; t++) {
        const r = tokenRect(t);
        if (r && r.top >= sRect.top) return t;
      }
    }
    return null;
  };

  const handleEdgePointerDown = (side: 'left' | 'right') => (e: PointerEvent) => {
    if (e.button !== 0) return;
    const article = articleRef.current;
    if (!article) return;
    e.preventDefault();
    e.stopPropagation();
    const width = article.getBoundingClientRect().width;
    const ch = settings.proseMeasureCh;
    const anchorToken = pickReflowAnchor();
    edgeDragRef.current = {
      side,
      startX: e.clientX,
      startWidth: width,
      pxPerCh: width / Math.max(1, ch),
      lastCh: ch,
      anchorToken,
      anchorY: anchorToken !== null ? tokenRect(anchorToken)?.top ?? 0 : 0,
    };
    setEdgeDragging(true);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleEdgePointerMove = (e: PointerEvent) => {
    const drag = edgeDragRef.current;
    const article = articleRef.current;
    if (!drag || !article) return;
    const dx = e.clientX - drag.startX;
    // Block is centered, so each side moves by dx: total width changes by 2*dx
    const delta = drag.side === 'right' ? dx * 2 : -dx * 2;
    const nextCh = Math.min(120, Math.max(30, (drag.startWidth + delta) / drag.pxPerCh));
    drag.lastCh = nextCh;
    // Live update without a storage round-trip per frame
    article.style.maxWidth = `${nextCh}ch`;

    // Keep the anchor line where it was on screen while lines rewrap
    const scroller = scrollerRef.current;
    if (scroller && drag.anchorToken !== null) {
      const r = tokenRect(drag.anchorToken);
      if (r) scroller.scrollTop += r.top - drag.anchorY;
    }
    // Re-measure the pill / line band in this same frame (not a frame late)
    setLayoutVersion((v) => v + 1);
  };

  const handleEdgePointerUp = (e: PointerEvent) => {
    const drag = edgeDragRef.current;
    if (!drag) return;
    edgeDragRef.current = null;
    setEdgeDragging(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    // Inline max-width stays until the stored setting lands (see effect below) to avoid snap-back
    updateSettings({ proseMeasureCh: Math.round(drag.lastCh * 2) / 2 });
  };

  useEffect(() => {
    if (!edgeDragRef.current && articleRef.current) articleRef.current.style.maxWidth = '';
  }, [settings.proseMeasureCh]);

  // ---- Reader mode: passive reading position + "back to your line" chip ----
  const lineRectOnScreen = (): 'above' | 'below' | null => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc) return null;
    const r = tokenRect(engine.currentIndex.value);
    if (!r) return null;
    const sRect = scroller.getBoundingClientRect();
    if (r.bottom < sRect.top) return 'above';
    if (r.top > sRect.bottom) return 'below';
    return null;
  };

  const tokenAtReadingLine = (): number | null => {
    const scroller = scrollerRef.current;
    const article = articleRef.current;
    if (!scroller || !article || !doc) return null;
    const sRect = scroller.getBoundingClientRect();
    const lineY = sRect.top + sRect.height * 0.3;
    for (const el of Array.from(article.querySelectorAll<HTMLElement>('[data-block-id]'))) {
      if (el.getBoundingClientRect().bottom < lineY) continue;
      const block = doc.blocks.find((b) => b.id === Number(el.getAttribute('data-block-id')));
      if (!block) return null;
      if ('startToken' in block) {
        for (let t = block.startToken; t < block.endToken; t++) {
          const r = tokenRect(t);
          if (r && r.bottom >= lineY) return t;
        }
        return block.startToken;
      }
      return 'tokenIndex' in block ? block.tokenIndex : null;
    }
    return null;
  };

  const handleScroll = () => {
    if (mode !== 'prose' || playing || compactStrip || !doc) return;
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      // A view-only jump (or its Go back) moved the view, not you
      if (!readingFrozenRef.current) {
        const t = tokenAtReadingLine();
        // Not frozen here means you moved the view yourself (or nothing froze it)
        if (t !== null) engine.setReadingPosition(t, { user: true });
        const sc = scrollerRef.current;
        const atBottom = sc ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2 : false;
        // The reading position reached the end marker after the main text
        const marker = endMarkerRef.current;
        let reached = atBottom;
        if (marker && sc) {
          const lineY = sc.getBoundingClientRect().top + sc.clientHeight * 0.3;
          if (marker.getBoundingClientRect().top <= lineY) reached = true;
        } else if (t !== null && t >= engine.bodyEndToken.value - 1) {
          reached = true;
        }
        if (reached) engine.reachedEnd();
      }
      setLineChip(lineRectOnScreen());
    });
  };

  /** You scrolled or moved the line yourself: the reading position follows the view again. */
  const unfreezeReading = () => {
    readingFrozenRef.current = false;
  };

  const jumpToLine = () => {
    const scroller = scrollerRef.current;
    const r = tokenRect(engine.currentIndex.value);
    if (!scroller || !r) return;
    const sRect = scroller.getBoundingClientRect();
    scroller.scrollTo({
      top: Math.max(0, scroller.scrollTop + (r.top - sRect.top) - sRect.height * 0.3),
      behavior: 'smooth',
    });
  };
  jumpToLineRef.current = jumpToLine;

  // Register the stage handle (full-size stage only)
  const stageHandle: StageHandle = {
    viewAnchor() {
      const scroller = scrollerRef.current;
      const t = tokenAtReadingLine();
      if (!scroller || t === null) return null;
      const r = tokenRect(t);
      return { token: t, offsetPx: r ? r.top - scroller.getBoundingClientRect().top : scroller.clientHeight * 0.3 };
    },
    rangeForTokens: (start, end) => buildRangeFromTokens(tokenAnchorsRef.current, start, end),
    rangesInBlock(blockId, needle) {
      const el = articleRef.current?.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
      const q = needle.toLowerCase();
      if (!el || !q) return [];
      const out: Range[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.nodeValue ?? '').toLowerCase();
        for (let at = text.indexOf(q); at !== -1; at = text.indexOf(q, at + q.length)) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + q.length);
          out.push(range);
        }
      }
      return out;
    },
    tokenAtPoint(x, y) {
      const caret = resolveCaretPoint({ clientX: x, clientY: y } as MouseEvent, rootNode);
      if (!caret || !(caret.node instanceof Text)) return null;
      const entries = textNodeMapRef.current.get(caret.node);
      return entries ? lookupTokenInEntries(entries, caret.offset) : null;
    },
    moveLine: (d, byParagraph) => {
      unfreezeReading();
      stageOpsRef.current?.moveLine(d, byParagraph);
    },
    jumpToLine: () => {
      unfreezeReading();
      jumpToLineRef.current();
    },
    glide: (d) => {
      if (d !== 0) unfreezeReading();
      stageOpsRef.current?.glide(d);
    },
    scrollByViewport: (fraction) => {
      unfreezeReading();
      stageOpsRef.current?.scrollByViewport(fraction);
    },
    scrollToEdge: (edge) => {
      unfreezeReading();
      stageOpsRef.current?.scrollToEdge(edge);
    },
  };
  const stageHandleRef = useRef(stageHandle);
  stageHandleRef.current = stageHandle;
  useEffect(() => {
    if (compactStrip || !handleRef) return;
    const proxy: StageHandle = {
      viewAnchor: () => stageHandleRef.current.viewAnchor(),
      rangeForTokens: (a, b) => stageHandleRef.current.rangeForTokens(a, b),
      rangesInBlock: (id, needle) => stageHandleRef.current.rangesInBlock(id, needle),
      tokenAtPoint: (x, y) => stageHandleRef.current.tokenAtPoint(x, y),
      moveLine: (d, byParagraph) => stageHandleRef.current.moveLine(d, byParagraph),
      jumpToLine: () => stageHandleRef.current.jumpToLine(),
      glide: (d) => stageHandleRef.current.glide(d),
      scrollByViewport: (fraction) => stageHandleRef.current.scrollByViewport(fraction),
      scrollToEdge: (edge) => stageHandleRef.current.scrollToEdge(edge),
    };
    handleRef.current = proxy;
    return () => {
      if (handleRef.current === proxy) handleRef.current = null;
    };
  }, [compactStrip, handleRef]);

  // Go back returns to a token (not a pixel offset), so it survives reflows in between
  useEffect(() => {
    if (compactStrip) return;
    const provider = () => stageHandleRef.current.viewAnchor();
    engine.registerViewAnchorProvider(provider);
    return () => engine.registerViewAnchorProvider(null);
  }, [compactStrip, engine]);

  useEffect(() => {
    setLineChip(mode === 'prose' && !compactStrip ? lineRectOnScreen() : null);
  }, [currentIndex, mode, domVersion, layoutVersion, compactStrip]);

  // The "Your line" button lives in the bottom bar; report state up to ReaderApp
  useEffect(() => {
    if (compactStrip) return;
    onLineNavChange?.({
      dir: lineChip,
      jump: () => jumpToLineRef.current(),
      canGoBack,
      goBack: () => {
        engine.goBack();
      },
    });
  }, [lineChip, canGoBack, compactStrip]);
  useEffect(() => {
    readingFrozenRef.current = false;
    pendingViewRef.current = null;
  }, [doc?.id]);
  useEffect(() => () => onLineNavChange?.(null), []);

  const handleUserScrollIntent = () => {
    if (!playing || (mode !== 'guided' && mode !== 'split')) return;
    setAutoScrollDetached(true);
    if (detachTimerRef.current !== null) {
      clearTimeout(detachTimerRef.current);
    }
    detachTimerRef.current = setTimeout(() => {
      detachTimerRef.current = null;
      setAutoScrollDetached(false);
    }, 4500);
  };

  handleUserScrollIntentRef.current = handleUserScrollIntent;

  const handleResumeAutoScroll = () => {
    if (detachTimerRef.current !== null) {
      clearTimeout(detachTimerRef.current);
      detachTimerRef.current = null;
    }
    setAutoScrollDetached(false);
    lastLineTopRef.current = null;
    scrollToActiveBand(true);
  };

  const evaluateSelection = () => {
    const articleEl = articleRef.current;
    if (!articleEl || !doc) {
      setPendingSelection(null);
      return;
    }
    const range = getSelectionRange(rootNode);
    if (!range || range.collapsed) {
      setPendingSelection(null);
      return;
    }

    const startTok = findBoundaryToken(
      range.startContainer,
      range.startOffset,
      false,
      articleEl,
      textNodeMapRef.current,
    );
    const endTok = findBoundaryToken(
      range.endContainer,
      range.endOffset,
      true,
      articleEl,
      textNodeMapRef.current,
    );
    if (startTok === null || endTok === null) {
      setPendingSelection(null);
      return;
    }

    const lo = Math.min(startTok, endTok);
    const hi = Math.max(startTok, endTok);

    let rect: DOMRect;
    if ('getBoundingClientRect' in range && typeof range.getBoundingClientRect === 'function') {
      rect = range.getBoundingClientRect();
    } else {
      const domRange = document.createRange();
      domRange.setStart(range.startContainer, range.startOffset);
      domRange.setEnd(range.endContainer, range.endOffset);
      rect = domRange.getBoundingClientRect();
    }

    if (rect.width === 0 && rect.height === 0) {
      setPendingSelection(null);
      return;
    }

    setPendingSelection({ startToken: lo, endToken: hi, rect });
  };

  const handleArticleClick = (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (!target) return;

    // If user just dragged a selection, keep the highlight button and do not jump
    const range = getSelectionRange(rootNode);
    if (range && !range.collapsed) {
      return;
    }
    setPendingSelection(null);

    if (target.closest('button')) return;

    const citeEl = target.closest('[data-cite-text]');
    if (citeEl) {
      // The hover card layer (ui/cards) opens and pins the card
      e.preventDefault();
      return;
    }

    const footnoteEl = target.closest('[data-footnote-id]');
    if (footnoteEl) {
      e.preventDefault();
      return;
    }

    const linkEl = target.closest('a[href]');
    if (linkEl) {
      const internal = internalTargetBlock(linkEl.getAttribute('href'));
      if (internal) {
        e.preventDefault();
        const to = blockFirstToken(internal);
        if (to !== null) engine.peek(to, 'link', { fromToken: tokenOfElement(linkEl) ?? undefined });
      }
      return;
    }

    if (target.closest('.nova-figure, .nova-code-block, .nova-table-wrap, .nova-math-block')) {
      return;
    }

    const caret = resolveCaretPoint(e, rootNode);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return;

    const entries = textNodeMapRef.current.get(caret.node as Text);
    if (!entries) return;

    const tokenIdx = lookupTokenInEntries(entries, caret.offset);
    if (tokenIdx !== null) {
      // A click on a visible word never scrolls: remember where the engine landed
      // (past a hidden citation run this is not the clicked token).
      unfreezeReading();
      engine.seekToToken(tokenIdx);
      selfSeekTargetRef.current = engine.currentIndex.value;
    }
  };

  const handleArticleContextMenu = (e: MouseEvent) => {
    if (!onContextMenuRequest || e.shiftKey || !doc) return;
    const target = e.target as Element | null;
    if (target?.closest('a[href], img, .nova-code-block')) return;
    e.preventDefault();

    let selection: { startToken: number; endToken: number } | null = null;
    if (pendingSelection) {
      selection = { startToken: pendingSelection.startToken, endToken: pendingSelection.endToken };
    }

    let tokenIndex: number | null = null;
    const caret = resolveCaretPoint(e, rootNode);
    if (caret && caret.node.nodeType === Node.TEXT_NODE) {
      const entries = textNodeMapRef.current.get(caret.node as Text);
      if (entries) tokenIndex = lookupTokenInEntries(entries, caret.offset);
    }
    if (tokenIndex === null) {
      const blockEl = target?.closest('[data-block-id]');
      const id = blockEl ? Number(blockEl.getAttribute('data-block-id')) : NaN;
      const block = doc.blocks.find((b) => b.id === id);
      if (block && 'startToken' in block) tokenIndex = block.startToken;
    }
    if (tokenIndex === null && !selection) return;

    onContextMenuRequest({ x: e.clientX, y: e.clientY, tokenIndex, selection });
  };

  // ---- In-page links (Figure 6, Section 4.2): jump inside the reader --------
  const internalTargetBlock = (href: string | null): Block | null => {
    if (!href || !doc?.anchors) return null;
    let hash = '';
    try {
      const u = new URL(href, doc.meta.url || 'https://nova.invalid/');
      if (!href.startsWith('#') && doc.meta.url && !sameDocumentUrl(u.href, doc.meta.url)) return null;
      hash = u.hash.slice(1);
    } catch {
      return null;
    }
    try {
      hash = decodeURIComponent(hash);
    } catch {
      // keep raw
    }
    const id = doc.anchors[hash];
    return id === undefined ? null : doc.blocks.find((b) => b.id === id) ?? null;
  };

  /** Brief highlight on where a jump landed (or the link it came from, on Go back). */
  const flashElement = (el: HTMLElement) => {
    el.classList.remove('nova-jump-flash');
    void el.offsetWidth;
    el.classList.add('nova-jump-flash');
    setTimeout(() => el.classList.remove('nova-jump-flash'), 2300);
  };

  /** Token of the first word inside `el` (a link, a marker), if it maps to one. */
  const tokenOfElement = (el: Element): number | null => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const entries = textNodeMapRef.current.get(node as Text);
      if (entries && entries.length > 0) return entries[0].tokenIndex;
    }
    return null;
  };

  /** Element that stands for token `t` when it is flashed: its block (or its link, for Go back). */
  const blockElementOfToken = (t: number): HTMLElement | null => {
    const blockId = doc?.tokens[t]?.blockId;
    if (blockId === undefined) return null;
    return articleRef.current?.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`) ?? null;
  };

  const linkElementOfToken = (t: number): HTMLElement | null => {
    const a = tokenAnchorsRef.current[t];
    const el = a?.startNode.parentElement?.closest<HTMLElement>('a[href]');
    return el && articleRef.current?.contains(el) ? el : null;
  };

  /** Paint tokens start..end as the peek target for a moment (search hits, sentences). */
  const flashTokens = (start: number, end: number) => {
    const registry = getHighlightRegistry();
    const range = buildRangeFromTokens(tokenAnchorsRef.current, start, end);
    if (!registry || !range) return;
    registry.set('nova-peek-target', new Highlight(range));
    if (peekFlashTimerRef.current !== null) clearTimeout(peekFlashTimerRef.current);
    peekFlashTimerRef.current = setTimeout(() => {
      peekFlashTimerRef.current = null;
      registry.delete('nova-peek-target');
    }, 1600);
  };

  /** Runs `fire` once the smooth scroll has arrived (not while it is still travelling). */
  const afterScroll = (fire: () => void, willScroll: boolean) => {
    const scroller = scrollerRef.current;
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      scroller?.removeEventListener('scrollend', once);
      fire();
    };
    if (!willScroll || !scroller) {
      once();
      return;
    }
    scroller.addEventListener('scrollend', once, { once: true });
    setTimeout(once, 1500); // fallback for browsers without scrollend
  };

  /**
   * View-only jumps (links, search, outline…) and their Go back. They move the view and
   * flash where they landed; line focus, the cursor and the reading position stay put.
   * Returns false when the target is not rendered yet (a collapsed section expanding).
   */
  const applyViewRequest = (req: ViewRequest): boolean => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc) return false;
    const sRect = scroller.getBoundingClientRect();

    if (req.type === 'restore') {
      const anchor = req.anchor;
      const r = anchor ? tokenRect(anchor.token) ?? blockElementOfToken(anchor.token)?.getBoundingClientRect() : null;
      if (anchor && !r) {
        const sec = hiddenSectionAt(engine.hiddenSections.value, anchor.token);
        if (sec) {
          engine.expandSection(sec.id);
          return false;
        }
      }
      readingFrozenRef.current = true;
      if (playing) handleUserScrollIntent();
      let target = scroller.scrollTop;
      if (anchor && r) target = scroller.scrollTop + (r.top - sRect.top) - anchor.offsetPx;
      target = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, target));
      const willScroll = Math.abs(target - scroller.scrollTop) > 2;
      scroller.scrollTo({ top: target, behavior: 'smooth' });
      const from = req.flashToken;
      if (from !== undefined) {
        afterScroll(() => {
          const link = linkElementOfToken(from);
          if (link) flashElement(link);
          else flashTokens(from, from);
        }, willScroll);
      }
      return true;
    }

    // peek
    const sec = hiddenSectionAt(engine.hiddenSections.value, req.token);
    if (sec) {
      engine.expandSection(sec.id);
      return false;
    }
    const tokenLevel = req.endToken !== undefined;
    const el = tokenLevel ? null : blockElementOfToken(req.token);
    const r =
      el?.getBoundingClientRect() ?? tokenRect(req.token) ?? blockElementOfToken(req.token)?.getBoundingClientRect();
    if (!r) return false;
    readingFrozenRef.current = true;
    if (playing) handleUserScrollIntent(); // pause auto-follow while you look
    const target = Math.max(
      0,
      Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + (r.top - sRect.top) - sRect.height * 0.3),
    );
    const willScroll = Math.abs(target - scroller.scrollTop) > 2;
    scroller.scrollTo({ top: target, behavior: 'smooth' });
    afterScroll(() => {
      if (el) flashElement(el);
      else flashTokens(req.token, req.endToken ?? req.token);
    }, willScroll);
    return true;
  };
  const applyViewRequestRef = useRef(applyViewRequest);
  applyViewRequestRef.current = applyViewRequest;

  const viewRequest = engine.viewRequest.value;
  useEffect(() => {
    if (compactStrip) return;
    if (viewRequest && viewRequest.seq !== lastViewSeqRef.current) {
      lastViewSeqRef.current = viewRequest.seq;
      pendingViewRef.current = viewRequest;
    }
    const pending = pendingViewRef.current;
    if (!pending) return;
    if (applyViewRequestRef.current(pending)) pendingViewRef.current = null;
  }, [viewRequest, domVersion, hiddenSections, compactStrip]);

  const handleHighlightSelection = async (e: MouseEvent) => {
    e.stopPropagation();
    if (!pendingSelection) return;
    const { startToken, endToken } = pendingSelection;
    setPendingSelection(null);
    clearSelection(rootNode);
    await engine.addHighlightRange(startToken, endToken);
  };

  const handleCopyCode = async (e: MouseEvent, blockId: number, code: string) => {
    e.stopPropagation();
    try {
      await navigator.clipboard?.writeText(code);
      setCopiedBlockId(blockId);
      setTimeout(() => {
        setCopiedBlockId((curr) => (curr === blockId ? null : curr));
      }, 1600);
    } catch {
      // Ignore clipboard write errors in restricted contexts
    }
  };

  // Typography changed: measure the anchor line now, while the DOM still has the old
  // layout (this stage's style is only patched after render). Restored in a layout effect.
  if (typoSigRef.current !== typoSignature) {
    typoSigRef.current = typoSignature;
    if (!edgeDragRef.current && doc) {
      const t = pickReflowAnchor();
      const r = t !== null ? tokenRect(t) : null;
      reflowAnchorRef.current = t !== null && r ? { token: t, y: r.top } : null;
    }
  }

  if (!doc) {
    return (
      <div
      class={compactStrip ? 'nova-prose-stage nova-prose-stage--compact' : 'nova-prose-stage'}
      style={stageStyle}
    >
        <div class="nova-prose-empty">No document loaded.</div>
      </div>
    );
  }

  const spotlightActive = mode === 'guided' && settings.spotlightDimming && playing;
  const activeBlockId = activeBlock?.id ?? -1;
  const blockSections = mapBlocksToHiddenSections(doc.blocks, hiddenSections);
  const stubbed = new Set<string>();

  // End of the main text: Reader's end marker (one more "line" the focus can move onto,
  // which marks finishing the text) and the slot for the long-tier finishing text. They
  // sit before the first back-matter block (or its collapsed stub), or after the last block.
  const bodyEnd = engine.bodyEndToken.value;
  const endBeforeId =
    bodyEnd < doc.tokens.length
      ? (doc.blocks.find((b) => {
          const start = 'startToken' in b ? b.startToken : 'tokenIndex' in b ? b.tokenIndex : -1;
          return start >= bodyEnd;
        })?.id ?? null)
      : null;
  const endNodes = compactStrip ? null : (
    <div key="nova-prose-end" class="nova-prose-end">
      {mode === 'prose' && (
        <div
          ref={endMarkerRef}
          class={`nova-prose-end-marker${atEnd ? ' is-focused' : ''}`}
          title="End of the main text"
          onClick={() => {
            setAtEnd(true);
            engine.reachedEnd();
          }}
        >
          <span class="nova-prose-end-label">End</span>
        </div>
      )}
      {/* Finishing a long text: CompletionReward draws its rule and numbers here */}
      <div
        class="nova-prose-end-slot"
        ref={(el) => {
          if (el) proseEndSlot.value = el;
          else if (proseEndSlot.peek()?.isConnected === false) proseEndSlot.value = null;
        }}
      />
    </div>
  );

  // Selection floating button coordinates clamped inside viewport
  let selectionBtnStyle: Record<string, string> | undefined;
  if (pendingSelection) {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const left = Math.max(12, Math.min(vw - 180, pendingSelection.rect.left + pendingSelection.rect.width / 2 - 80));
    const top =
      pendingSelection.rect.top > 56
        ? pendingSelection.rect.top - 40
        : pendingSelection.rect.bottom + 8;
    selectionBtnStyle = {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
    };
  }

  return (
    <div
      class={compactStrip ? 'nova-prose-stage nova-prose-stage--compact' : 'nova-prose-stage'}
      style={stageStyle}
      data-edge-fade={settings.readerEdgeFade && !compactStrip ? 'true' : undefined}
      data-line-style={settings.lineFocusStyle}
    >
      <div
        ref={scrollerRef}
        class={
          compactStrip ? 'nova-prose-scroller nova-prose-scroller--compact' : 'nova-prose-scroller'
        }
        onWheel={() => {
          unfreezeReading();
          handleUserScrollIntent();
        }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          touchStartRef.current = t ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchMove={(e) => {
          // Scrolling by finger is a vertical drag: a tap, a hold or a sideways speed
          // swipe (ui/touch) leaves the reading position and auto-scroll alone
          const start = touchStartRef.current;
          const t = e.touches[0];
          if (!start || !t) return;
          const dx = Math.abs(t.clientX - start.x);
          const dy = Math.abs(t.clientY - start.y);
          if (dy < 10 || dy < dx) return;
          touchStartRef.current = null;
          unfreezeReading();
          handleUserScrollIntent();
        }}
        onPointerDown={(e) => {
          // Dragging the scrollbar (the scroller itself, not its text) is scrolling yourself
          if (e.target === e.currentTarget) unfreezeReading();
        }}
        onScroll={handleScroll}
        onPointerMove={handleScrollerPointerMove}
        onPointerLeave={() => {
          if (!edgeDragRef.current) setEdgeNear(null);
        }}
      >
        <article
          ref={articleRef}
          class={[
            'nova-prose-article',
            compactStrip ? 'nova-prose-article--compact' : '',
            spotlightActive ? 'nova-spotlight-active' : '',
            edgeDragging ? 'is-resizing' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={handleArticleClick}
          onDblClick={handleArticleClick}
          onContextMenu={handleArticleContextMenu}
          onMouseUp={evaluateSelection}
          onKeyUp={evaluateSelection}
        >
          <div ref={lineFocusRef} class="nova-line-focus" aria-hidden="true" />
          <div ref={wordPillLayerRef} class="nova-word-pill-layer" aria-hidden="true" />
          {!compactStrip &&
            (['left', 'right'] as const).map((side) => (
              <div
                key={side}
                class={`nova-measure-handle nova-measure-handle--${side}${
                  edgeNear === side || edgeDragging ? ' is-visible' : ''
                }`}
                role="separator"
                aria-orientation="vertical"
                aria-label="Drag to resize line width"
                title="Drag to resize line width"
                onPointerDown={handleEdgePointerDown(side)}
                onPointerMove={handleEdgePointerMove}
                onPointerUp={handleEdgePointerUp}
                onPointerCancel={handleEdgePointerUp}
                onClick={(e) => e.stopPropagation()}
              />
            ))}
          {!compactStrip && (
            <header class="nova-prose-header">
              <h1 class="nova-prose-doc-title">{doc.meta.title}</h1>
              <div class="nova-prose-meta">
                {doc.meta.author && <span class="nova-prose-author">{doc.meta.author}</span>}
                {doc.meta.siteName && <span class="nova-prose-site">{doc.meta.siteName}</span>}
                <span class="nova-prose-stats">
                  {doc.tokens.length.toLocaleString()} words • {formatReadTime(totalMs)}
                </span>
                {doc.meta.url && safeLinkUrl(doc.meta.url) && (
                  <a
                    class="nova-prose-source-link"
                    href={safeLinkUrl(doc.meta.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Original source ↗
                  </a>
                )}
              </div>
            </header>
          )}

          {doc.blocks.map((block) => [block.id === endBeforeId ? endNodes : null, ((): VNode | null => {
            // Collapsed back matter: one stub line in place of the whole section
            const hiddenIn = blockSections.get(block.id);
            if (hiddenIn) {
              if (stubbed.has(hiddenIn.id)) return null;
              stubbed.add(hiddenIn.id);
              return (
                <CollapsedSectionStub
                  key={`${doc.id}-stub-${hiddenIn.id}`}
                  doc={doc}
                  section={hiddenIn}
                  onShow={(id) => engine.expandSection(id)}
                />
              );
            }
            const isActiveBlock = block.id === activeBlockId;
            const activeAttr = isActiveBlock ? 'true' : undefined;

            if (
              block.type === 'heading' ||
              block.type === 'paragraph' ||
              block.type === 'blockquote' ||
              block.type === 'callout' ||
              block.type === 'list-item'
            ) {
              return (
                <ProseTextBlock
                  key={`${doc.id}-${block.id}`}
                  doc={doc}
                  block={block}
                  isActiveBlock={isActiveBlock}
                  bionicMode={settings.bionicMode}
                  bionicStrength={settings.bionicStrength}
                  skipCitations={settings.skipCitations}
                  citationMarker={settings.citationMarker}
                  tokenAnchorsRef={tokenAnchorsRef}
                  textNodeMapRef={textNodeMapRef}
                  onBlockBuilt={handleBlockBuilt}
                />
              );
            }

            if (block.type === 'figure') {
              return (
                <figure
                  key={`${doc.id}-${block.id}`}
                  class="nova-figure"
                  data-block-id={block.id}
                  data-token-index={block.tokenIndex}
                  data-active-block={activeAttr}
                  onClick={() => {
                    engine.activeMediaBlock.value = block;
                  }}
                >
                  <img src={safeImageUrl(block.src)} alt={block.alt} loading="lazy" />
                  {block.captionText && <figcaption>{block.captionText}</figcaption>}
                </figure>
              );
            }

            if (block.type === 'code-block') {
              return (
                <div
                  key={`${doc.id}-${block.id}`}
                  class="nova-code-block"
                  data-block-id={block.id}
                  data-token-index={block.tokenIndex}
                  data-active-block={activeAttr}
                >
                  <div class="nova-code-header">
                    <span class="nova-code-lang">{block.language || 'code'}</span>
                    <button
                      type="button"
                      class="nova-code-copy-btn"
                      onClick={(e) => handleCopyCode(e, block.id, block.code)}
                    >
                      {copiedBlockId === block.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre class="nova-code-pre">
                    <code>{block.code}</code>
                  </pre>
                </div>
              );
            }

            if (block.type === 'table') {
              return (
                <div
                  key={`${doc.id}-${block.id}`}
                  class="nova-table-wrap"
                  data-block-id={block.id}
                  data-token-index={block.tokenIndex}
                  data-active-block={activeAttr}
                >
                  <table class="nova-table">
                    {block.headers.length > 0 && (
                      <thead>
                        <tr>
                          {block.headers.map((h, hIdx) => (
                            <th key={hIdx}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                    )}
                    <tbody>
                      {block.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }

            if (block.type === 'math-block') {
              return (
                <div
                  key={`${doc.id}-${block.id}`}
                  class="nova-math-block"
                  data-block-id={block.id}
                  data-token-index={block.tokenIndex}
                  data-active-block={activeAttr}
                  onClick={() => {
                    engine.activeMediaBlock.value = block;
                  }}
                >
                  {doc.math?.[`block:${block.tex}`] ? (
                    <div
                      class="nova-math-display"
                      // Sanitized at ingestion through a MathML allowlist (src/ingestion/mathml.ts)
                      dangerouslySetInnerHTML={{ __html: doc.math[`block:${block.tex}`] }}
                    />
                  ) : (
                    <code>{block.tex}</code>
                  )}
                </div>
              );
            }

            return (
              <hr
                key={`${doc.id}-${block.id}`}
                class="nova-hr"
                data-block-id={block.id}
                data-active-block={activeAttr}
              />
            );
          })()])}
          {endBeforeId === null ? endNodes : null}
        </article>
      </div>

      {pendingSelection && selectionBtnStyle && (
        <button
          type="button"
          class="nova-selection-hl-btn"
          style={selectionBtnStyle}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleHighlightSelection}
        >
          ★ Highlight Selection
        </button>
      )}

      {autoScrollDetached && (
        <button
          type="button"
          class="nova-resume-autoscroll-btn"
          onClick={handleResumeAutoScroll}
        >
          Resume Auto-Scroll ↘
        </button>
      )}
    </div>
  );
}
