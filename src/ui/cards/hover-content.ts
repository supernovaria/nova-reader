/**
 * What a hover card shows for a marker in the text: a footnote, a citation (its
 * reference list entries), an in-page link (figure or section) or an external link.
 */
import { lookupCitation } from '../../engine/references';
import { sameDocumentUrl } from '../../shared/find-on-page';
import { TokenFlag, type Block, type NovaDocument } from '../../shared/types';
import type { HoverContent } from './HoverCard';

/** Elements in the text that open a card */
export const CARD_TRIGGER_SELECTOR = '[data-footnote-id], [data-cite-text], a[href]';

const EXCERPT_MAX = 300;

function clip(text: string, max = EXCERPT_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function inlineText(block: Block): string {
  return 'inlines' in block ? block.inlines.map((s) => s.text).join('') : '';
}

/** In-page link target ("#S4.F6") -> block, via doc.anchors */
export function internalTargetBlock(doc: NovaDocument, href: string | null): Block | null {
  if (!href || !doc.anchors) return null;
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
}

function blockContent(doc: NovaDocument, block: Block): HoverContent {
  if (block.type === 'figure') {
    return { kind: 'figure', src: block.src, caption: clip(block.captionText || block.alt || ''), blockId: block.id };
  }
  if (block.type === 'heading') {
    const i = doc.blocks.indexOf(block);
    const next = doc.blocks.slice(i + 1).find((b) => b.type !== 'heading' && inlineText(b).trim());
    return { kind: 'section', title: inlineText(block).trim(), excerpt: next ? clip(inlineText(next)) : '', blockId: block.id };
  }
  const title =
    block.type === 'table' ? 'Table' : block.type === 'code-block' ? 'Code' : block.type === 'math-block' ? 'Equation' : '';
  let excerpt = '';
  if (block.type === 'table') excerpt = [block.headers.join(' · '), ...block.rows.slice(0, 2).map((r) => r.join(' · '))].join('\n');
  else if (block.type === 'code-block') excerpt = block.code.slice(0, EXCERPT_MAX);
  else if (block.type === 'math-block') excerpt = block.tex;
  else excerpt = clip(inlineText(block));
  return { kind: 'section', title, excerpt, blockId: block.id };
}

export function footnoteContent(doc: NovaDocument, id: string): HoverContent | null {
  const fn = doc.footnotes?.[id];
  if (!fn) return null;
  return { kind: 'footnote', label: fn.label || id, text: fn.text };
}

export function citationContent(doc: NovaDocument, citeText: string): HoverContent {
  const entries = lookupCitation(doc, citeText);
  if (entries.length) return { kind: 'citation', entries: entries.map((e) => ({ label: e.label, text: e.text, token: e.token })) };
  // Not in the reference list: show the citation itself
  const inner = citeText.trim().replace(/^[([]+/, '').replace(/[)\]]+$/, '').trim();
  return { kind: 'citation', entries: inner.split(/\s*;\s*/).filter(Boolean).map((text) => ({ label: '', text })) };
}

/** Card for a marker element in the rendered text, with a stable id */
export function contentForElement(doc: NovaDocument, el: Element): { id: string; content: HoverContent } | null {
  const fnId = el.getAttribute('data-footnote-id');
  if (fnId) {
    const content = footnoteContent(doc, fnId);
    return content ? { id: `fn:${fnId}`, content } : null;
  }
  const citeText = el.getAttribute('data-cite-text');
  if (citeText) return { id: `cite:${citeText}`, content: citationContent(doc, citeText) };
  const href = el.getAttribute('href');
  if (href) {
    const block = internalTargetBlock(doc, href);
    if (block) return { id: `block:${block.id}`, content: blockContent(doc, block) };
    if (/^(https?:|mailto:)/i.test(href) || href.startsWith('//')) return { id: `link:${href}`, content: { kind: 'link', url: href } };
  }
  return null;
}

/** The run of citation tokens around `token` within its block, or null */
export function citationRunAt(doc: NovaDocument, token: number): [number, number] | null {
  const tokens = doc.tokens;
  const tok = tokens[token];
  if (!tok || (tok.flags & TokenFlag.Citation) === 0) return null;
  let a = token;
  let b = token;
  while (a > 0 && tokens[a - 1].blockId === tok.blockId && tokens[a - 1].flags & TokenFlag.Citation) a--;
  while (b + 1 < tokens.length && tokens[b + 1].blockId === tok.blockId && tokens[b + 1].flags & TokenFlag.Citation) b++;
  return [a, b];
}

export function citationTextFor(doc: NovaDocument, start: number, end: number): string {
  return doc.tokens.slice(start, end + 1).map((t) => t.raw).join(' ');
}

/** A reference-like spot near `from`: a footnote marker, a citation or an in-page link */
export function nearestReference(
  doc: NovaDocument,
  from: number,
  reach = 120,
): { start: number; end: number; id: string; content: HoverContent } | null {
  const tokens = doc.tokens;
  const at = (t: number) => {
    const tok = tokens[t];
    if (!tok) return null;
    if (tok.footnoteId) {
      const content = footnoteContent(doc, tok.footnoteId);
      if (content) return { start: t, end: t, id: `fn:${tok.footnoteId}`, content };
    }
    const run = citationRunAt(doc, t);
    if (run) {
      const text = citationTextFor(doc, run[0], run[1]);
      return { start: run[0], end: run[1], id: `cite:${text}`, content: citationContent(doc, text) };
    }
    if (tok.linkUrl) {
      const block = internalTargetBlock(doc, tok.linkUrl);
      if (block) return { start: t, end: t, id: `block:${block.id}`, content: blockContent(doc, block) };
    }
    return null;
  };
  for (let d = 0; d <= reach; d++) {
    const ahead = at(from + d);
    if (ahead) return ahead;
    if (d > 0) {
      const behind = at(from - d);
      if (behind) return behind;
    }
  }
  return null;
}

/** Where "Go to" leads, or null when the content has no place in the text */
export function targetToken(doc: NovaDocument, content: HoverContent): number | null {
  if (content.kind === 'citation') return content.entries.find((e) => e.token !== undefined)?.token ?? null;
  if (content.kind === 'figure' || content.kind === 'section') {
    const block = doc.blocks.find((b) => b.id === content.blockId);
    if (!block) return null;
    if ('tokenIndex' in block) return block.tokenIndex;
    if ('startToken' in block) return block.startToken;
  }
  return null;
}
