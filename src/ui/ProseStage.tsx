import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  TokenFlag,
  type Block,
  type NovaDocument,
  type StageProps,
  type Token,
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
  } else if (tok.linkUrl) {
    const a = document.createElement('a');
    a.className = 'nova-prose-link';
    a.href = tok.linkUrl;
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

function splitBionicParts(text: string): { head: string; tail: string } | null {
  if (!HAS_ALNUM_RE.test(text)) return null;
  const segments: Array<{ segment: string; index: number }> = [];
  for (const item of graphemeSegmenter.segment(text)) {
    segments.push({ segment: item.segment, index: item.index });
  }
  if (segments.length === 0) return null;
  const boldCount = Math.ceil(segments.length * 0.4);
  const splitOffset = boldCount < segments.length ? segments[boldCount].index : text.length;
  return {
    head: text.slice(0, splitOffset),
    tail: text.slice(splitOffset),
  };
}

function renderTokenBlockDom(
  container: HTMLElement,
  doc: NovaDocument,
  block: Extract<
    Block,
    { type: 'heading' | 'paragraph' | 'blockquote' | 'callout' | 'list-item' }
  >,
  bionicMode: boolean,
  skipCitations: boolean,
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
    const sig = getWrapperSignature(tok, skipCitations);
    const needsSpace = i > block.startToken && tok.continuation === null;

    if (sig !== activeSignature) {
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

    const rawText = tok.raw;
    const hasAttachedFootnote =
      Boolean(tok.footnoteId) &&
      tok.strippedDisplay !== null &&
      rawText.length > tok.strippedDisplay.length &&
      rawText.startsWith(tok.strippedDisplay);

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
      const bionicParts = applyBionic ? splitBionicParts(baseText) : null;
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
    const bionicParts = applyBionic ? splitBionicParts(rawText) : null;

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
  skipCitations: boolean;
  tokenAnchorsRef: { current: Array<TokenDomAnchor | null> };
  textNodeMapRef: { current: WeakMap<Text, TextNodeTokenEntry[]> };
  onBlockBuilt: () => void;
}

function ProseTextBlock({
  doc,
  block,
  isActiveBlock,
  bionicMode,
  skipCitations,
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
      skipCitations,
      tokenAnchorsRef.current,
      textNodeMapRef.current,
    );
    onBlockBuilt();
  }, [doc, block, bionicMode, skipCitations]);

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

export function ProseStage({ engine, rootNode, onShowPreview, compactStrip }: ProseStageProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const tokenAnchorsRef = useRef<Array<TokenDomAnchor | null>>([]);
  const textNodeMapRef = useRef<WeakMap<Text, TextNodeTokenEntry[]>>(new WeakMap());
  const builtDocIdRef = useRef<string | null>(null);
  const lastLineTopRef = useRef<number | null>(null);
  const detachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPreviewTargetRef = useRef<Element | null>(null);

  const [domVersion, setDomVersion] = useState(0);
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
      onShowPreview?.(null);
      const registry = getHighlightRegistry();
      if (registry) {
        registry.delete('nova-active-word');
        registry.delete('nova-active-sentence');
        registry.delete('nova-user-highlights');
      }
    };
  }, []);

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

    // 1. Active word / phrase chunk
    const wordStart = activeChunk ? activeChunk.startToken : clampedIdx;
    const wordEnd = activeChunk ? Math.max(wordStart, activeChunk.endToken - 1) : clampedIdx;
    const wordRange = buildRangeFromTokens(anchors, wordStart, wordEnd);
    if (wordRange) {
      registry.set('nova-active-word', new Highlight(wordRange));
    } else {
      registry.delete('nova-active-word');
    }

    // 2. Active sentence wash
    const showSentence =
      settings.showSentenceHighlight && (mode === 'guided' || mode === 'split' || !playing);
    if (showSentence) {
      const tok = doc.tokens[clampedIdx];
      const sentId = tok.sentenceId;
      const sentStart = doc.sentenceStarts[sentId] ?? clampedIdx;
      const sentEnd =
        (sentId + 1 < doc.sentenceStarts.length ? doc.sentenceStarts[sentId + 1] : doc.tokens.length) -
        1;
      const sentRange = buildRangeFromTokens(anchors, sentStart, sentEnd);
      if (sentRange) {
        registry.set('nova-active-sentence', new Highlight(sentRange));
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
  ]);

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

  // Calm reading-band auto-scroll
  useEffect(() => {
    if (!doc || autoScrollDetached) return;
    if (playing || compactStrip || mode === 'guided') {
      scrollToActiveBand(false);
    }
  }, [currentIndex, doc?.id, playing, compactStrip, mode, autoScrollDetached, domVersion]);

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

    const footnoteEl = target.closest('[data-footnote-id]');
    if (footnoteEl) {
      e.preventDefault();
      if (doc) {
        const fnId = footnoteEl.getAttribute('data-footnote-id') ?? '';
        const fn = doc.footnotes[fnId];
        if (fn) {
          onShowPreview?.({
            rect: footnoteEl.getBoundingClientRect(),
            title: fn.label ? `Footnote ${fn.label}` : `Footnote ${fnId}`,
            body: fn.text,
          });
        }
      }
      return;
    }

    if (target.closest('a[href]')) {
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
      engine.seekToToken(tokenIdx);
    }
  };

  const showPreviewForElement = (el: Element) => {
    if (!doc || !onShowPreview) return;

    const fnId = el.getAttribute('data-footnote-id');
    if (fnId) {
      const fn = doc.footnotes[fnId];
      if (fn) {
        onShowPreview({
          rect: el.getBoundingClientRect(),
          title: fn.label ? `Footnote ${fn.label}` : `Footnote ${fnId}`,
          body: fn.text,
        });
      }
      return;
    }

    const href = el.getAttribute('href');
    if (href) {
      let title = 'Link';
      try {
        const parsed = new URL(href, doc.meta.url || 'https://example.com');
        title = parsed.hostname.replace(/^www\./i, '') || href;
      } catch {
        title = 'Link';
      }
      onShowPreview({
        rect: el.getBoundingClientRect(),
        title,
        body: el.textContent?.trim() || href,
        url: href,
      });
    }
  };

  const handleMouseOver = (e: MouseEvent) => {
    if (!onShowPreview) return;
    const trigger = (e.target as Element | null)?.closest?.('[data-footnote-id], a[href]') ?? null;
    if (trigger === lastPreviewTargetRef.current) return;
    lastPreviewTargetRef.current = trigger;
    if (trigger) {
      showPreviewForElement(trigger);
    } else {
      onShowPreview(null);
    }
  };

  const handleMouseOut = (e: MouseEvent) => {
    if (!onShowPreview) return;
    const related = e.relatedTarget as Element | null;
    const nextTrigger = related?.closest?.('[data-footnote-id], a[href]') ?? null;
    if (nextTrigger !== lastPreviewTargetRef.current) {
      lastPreviewTargetRef.current = nextTrigger;
      if (nextTrigger) {
        showPreviewForElement(nextTrigger);
      } else {
        onShowPreview(null);
      }
    }
  };

  const handleFocusIn = (e: FocusEvent) => {
    if (!onShowPreview) return;
    const trigger = (e.target as Element | null)?.closest?.('[data-footnote-id], a[href]') ?? null;
    if (trigger) {
      lastPreviewTargetRef.current = trigger;
      showPreviewForElement(trigger);
    }
  };

  const handleFocusOut = (e: FocusEvent) => {
    if (!onShowPreview) return;
    const related = e.relatedTarget as Element | null;
    const nextTrigger = related?.closest?.('[data-footnote-id], a[href]') ?? null;
    if (!nextTrigger) {
      lastPreviewTargetRef.current = null;
      onShowPreview(null);
    }
  };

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

  if (!doc) {
    return (
      <div class={compactStrip ? 'nova-prose-stage nova-prose-stage--compact' : 'nova-prose-stage'}>
        <div class="nova-prose-empty">No document loaded.</div>
      </div>
    );
  }

  const spotlightActive = mode === 'guided' && settings.spotlightDimming && playing;
  const activeBlockId = activeBlock?.id ?? -1;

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
    <div class={compactStrip ? 'nova-prose-stage nova-prose-stage--compact' : 'nova-prose-stage'}>
      <div
        ref={scrollerRef}
        class={
          compactStrip ? 'nova-prose-scroller nova-prose-scroller--compact' : 'nova-prose-scroller'
        }
        onWheel={handleUserScrollIntent}
        onTouchStart={handleUserScrollIntent}
      >
        <article
          ref={articleRef}
          class={[
            'nova-prose-article',
            compactStrip ? 'nova-prose-article--compact' : '',
            spotlightActive ? 'nova-spotlight-active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={handleArticleClick}
          onDblClick={handleArticleClick}
          onMouseUp={evaluateSelection}
          onKeyUp={evaluateSelection}
          onMouseOver={handleMouseOver}
          onMouseOut={handleMouseOut}
          onFocusIn={handleFocusIn}
          onFocusOut={handleFocusOut}
        >
          {!compactStrip && (
            <header class="nova-prose-header">
              <h1 class="nova-prose-doc-title">{doc.meta.title}</h1>
              <div class="nova-prose-meta">
                {doc.meta.author && <span class="nova-prose-author">{doc.meta.author}</span>}
                {doc.meta.siteName && <span class="nova-prose-site">{doc.meta.siteName}</span>}
                <span class="nova-prose-stats">
                  {doc.tokens.length.toLocaleString()} words • {formatReadTime(totalMs)}
                </span>
                {doc.meta.url && (
                  <a
                    class="nova-prose-source-link"
                    href={doc.meta.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Original source ↗
                  </a>
                )}
              </div>
            </header>
          )}

          {doc.blocks.map((block) => {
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
                  skipCitations={settings.skipCitations}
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
                  <img src={block.src} alt={block.alt} loading="lazy" />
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
                  <code>{block.tex}</code>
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
          })}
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
