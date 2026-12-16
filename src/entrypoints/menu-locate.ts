/**
 * Context menu helpers for the content script: what was right-clicked (a selection,
 * a word under the pointer). Finding that text in the extracted document is
 * `locateTextInDoc` in src/shared/locate-text.ts.
 */

export interface TextProbe {
  /** The selected text, or the clicked word */
  text: string;
  /** Text right before / after it on the page (a few words) */
  before: string;
  after: string;
}

const CONTEXT_CHARS = 80;

/** The probe for the current selection, or null */
export function selectionProbe(doc: Document = document): TextProbe | null {
  const sel = doc.getSelection?.();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const range = sel.getRangeAt(0);
  return {
    text,
    before: textBefore(range.startContainer, range.startOffset),
    after: textAfter(range.endContainer, range.endOffset),
  };
}

function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const d = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof d.caretPositionFromPoint === 'function') {
    const p = d.caretPositionFromPoint(x, y);
    if (p) return { node: p.offsetNode, offset: p.offset };
  }
  if (typeof d.caretRangeFromPoint === 'function') {
    const r = d.caretRangeFromPoint(x, y);
    if (r) return { node: r.startContainer, offset: r.startOffset };
  }
  return null;
}

const WORD_CHAR = /[\p{L}\p{N}'’-]/u;

/** The probe for the word under a point, or null when the point is not on a word */
export function wordProbeAt(x: number, y: number, doc: Document = document): TextProbe | null {
  const caret = caretAt(doc, x, y);
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
  const text = caret.node.textContent ?? '';
  let start = Math.min(caret.offset, text.length);
  let end = start;
  // The caret can sit just after the word's last letter
  if (!WORD_CHAR.test(text[start] ?? '') && start > 0 && WORD_CHAR.test(text[start - 1])) start--, end--;
  if (!WORD_CHAR.test(text[start] ?? '')) return null;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  const word = text.slice(start, end);
  if (!/[\p{L}\p{N}]/u.test(word)) return null;
  return { text: word, before: textBefore(caret.node, start), after: textAfter(caret.node, end) };
}

function blockOf(node: Node): Node {
  let el: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (el && el.nodeType === Node.ELEMENT_NODE) {
    const display = (el as Element).ownerDocument?.defaultView?.getComputedStyle?.(el as Element).display ?? '';
    if (display && display !== 'inline' && display !== 'contents') return el;
    el = el.parentNode;
  }
  return el ?? node;
}

function textBefore(node: Node, offset: number): string {
  const block = blockOf(node);
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(block);
  try {
    range.setEnd(node, offset);
  } catch {
    return '';
  }
  return range.toString().slice(-CONTEXT_CHARS);
}

function textAfter(node: Node, offset: number): string {
  const block = blockOf(node);
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(block);
  try {
    range.setStart(node, offset);
  } catch {
    return '';
  }
  return range.toString().slice(0, CONTEXT_CHARS);
}
