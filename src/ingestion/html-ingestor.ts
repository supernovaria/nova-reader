import DefuddleModule from 'defuddle';
import { Readability } from '@mozilla/readability';
import {
  TokenFlag,
  type FootnoteDef,
  type InlineSpan,
  type RawBlock,
  type RawIngestResult,
  type SourceType,
  type TokenFlagMask,
} from '../shared/types';
import {
  deduplicateMathElements,
  extractFootnotes,
  normalizeAndCleanImages,
  promoteNoscriptImages,
} from './dom-capture';
import { safeImageUrl, safeLinkUrl } from '../shared/safe-url';
import { compactAuthors, normalizeBibliography, removePageFurniture } from './latexml';

type DefuddleConstructor = new (
  doc: Document,
  options?: { url?: string },
) => { parse(): { content?: string; title?: string; author?: string; site?: string } };

const DefuddleCtor: DefuddleConstructor =
  (DefuddleModule as unknown as { default?: DefuddleConstructor; Defuddle?: DefuddleConstructor })
    .default ??
  (DefuddleModule as unknown as { Defuddle?: DefuddleConstructor }).Defuddle ??
  (DefuddleModule as unknown as DefuddleConstructor);

const MIN_ARTICLE_WORDS = 40;
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'iframe', 'template', 'head', 'svg']);
const BLOCK_CONTAINER_TAGS = new Set([
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'dl',
  'dd',
  'dt',
  'address',
  'details',
  'summary',
  'fieldset',
  'form',
]);

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function countWords(el: Element | null | undefined): number {
  const text = el?.textContent?.trim();
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

function makeSpan(
  text: string,
  flags: TokenFlagMask,
  linkUrl?: string,
  footnoteId?: string,
): InlineSpan {
  const span: InlineSpan = { text, flags };
  if (linkUrl) span.linkUrl = linkUrl;
  if (footnoteId) span.footnoteId = footnoteId;
  return span;
}

class InlineBuffer {
  private spans: InlineSpan[] = [];

  append(text: string, flags: TokenFlagMask, linkUrl?: string, footnoteId?: string): void {
    const normalized = text.replace(/\s+/g, ' ');
    if (!normalized) return;

    if (this.spans.length === 0) {
      const trimmedStart = normalized.replace(/^ +/, '');
      if (!trimmedStart) return;
      this.spans.push(makeSpan(trimmedStart, flags, linkUrl, footnoteId));
      return;
    }

    const last = this.spans[this.spans.length - 1];
    let toAdd = normalized;
    if (last.text.endsWith(' ') && toAdd.startsWith(' ')) {
      toAdd = toAdd.slice(1);
    }
    if (!toAdd) return;

    if (last.flags === flags && last.linkUrl === linkUrl && last.footnoteId === footnoteId) {
      last.text += toAdd;
    } else {
      this.spans.push(makeSpan(toAdd, flags, linkUrl, footnoteId));
    }
  }

  appendBreak(flags: TokenFlagMask, linkUrl?: string, footnoteId?: string): void {
    if (this.spans.length === 0) return;
    const last = this.spans[this.spans.length - 1];
    if (!last.text.endsWith(' ')) {
      this.append(' ', flags, linkUrl, footnoteId);
    }
  }

  hasContent(): boolean {
    return this.spans.some((s) => s.text.trim().length > 0);
  }

  finalize(): InlineSpan[] {
    while (this.spans.length > 0) {
      const last = this.spans[this.spans.length - 1];
      last.text = last.text.replace(/ +$/, '');
      if (last.text.length === 0) {
        this.spans.pop();
      } else {
        break;
      }
    }
    const result = this.spans;
    this.spans = [];
    return result;
  }
}

function isCalloutElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'aside') return true;
  if (el.hasAttribute('data-callout') || el.hasAttribute('data-callout-type')) return true;
  return el.classList.contains('callout');
}

function extractCalloutKind(el: Element): string | undefined {
  const attr =
    el.getAttribute('data-callout')?.trim() || el.getAttribute('data-callout-type')?.trim();
  if (attr) return attr.toLowerCase();

  for (const cls of Array.from(el.classList)) {
    const match = /^callout-(.+)$/i.exec(cls);
    if (match) return match[1].toLowerCase();
  }
  return undefined;
}

function isMathBlockElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'nova-math') {
    return el.getAttribute('data-display') === 'block';
  }
  if (el.getAttribute('data-nova-math') === 'block' || el.getAttribute('data-lang') === 'nova-math-block') {
    return true;
  }
  if (tag === 'pre') {
    const code = el.querySelector('code');
    if (
      code &&
      (code.getAttribute('data-nova-math') === 'block' ||
        code.getAttribute('data-lang') === 'nova-math-block' ||
        code.classList.contains('language-nova-math-block'))
    ) {
      return true;
    }
  }
  return false;
}

function isInlineMathElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'nova-math') {
    return el.getAttribute('data-display') !== 'block';
  }
  return (
    el.getAttribute('data-nova-math') === 'inline' ||
    el.getAttribute('data-lang') === 'nova-math-inline' ||
    el.classList.contains('language-nova-math-inline')
  );
}

function extractCodeLanguage(pre: Element): string {
  const codeEl = pre.querySelector('code');
  const candidates = [codeEl, pre];

  for (const el of candidates) {
    if (!el) continue;
    const dataLang = el.getAttribute('data-lang') || el.getAttribute('data-language');
    if (dataLang && dataLang !== 'nova-math-block' && dataLang !== 'nova-math-inline') {
      return dataLang.trim().toLowerCase();
    }
    const cls = el.getAttribute('class') || '';
    const match = /(?:^|\s)(?:language|lang)-([a-z0-9_+#.-]+)/i.exec(cls);
    if (match && match[1].toLowerCase() !== 'nova-math-block') {
      return match[1].toLowerCase();
    }
  }

  return '';
}

function extractTableBlock(tableEl: Element): RawBlock | null {
  const headers: string[] = [];
  const rows: string[][] = [];

  const ownRows = Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => tr.closest('table') === tableEl,
  );
  if (ownRows.length === 0) return null;

  const thead = tableEl.querySelector(':scope > thead');
  let bodyRows = ownRows;

  if (thead) {
    const headRows = Array.from(thead.querySelectorAll('tr')).filter(
      (tr) => tr.closest('table') === tableEl,
    );
    if (headRows.length > 0) {
      const headerCells = Array.from(headRows[0].querySelectorAll(':scope > th, :scope > td'));
      for (const cell of headerCells) {
        headers.push(normalizeWhitespace(cell.textContent || ''));
      }
      const headSet = new Set(headRows);
      bodyRows = ownRows.filter((tr) => !headSet.has(tr));
    }
  } else if (ownRows[0].querySelectorAll(':scope > th').length > 0) {
    const headerCells = Array.from(ownRows[0].querySelectorAll(':scope > th, :scope > td'));
    for (const cell of headerCells) {
      headers.push(normalizeWhitespace(cell.textContent || ''));
    }
    bodyRows = ownRows.slice(1);
  }

  for (const tr of bodyRows) {
    const cells = Array.from(tr.querySelectorAll(':scope > td, :scope > th')).map((c) =>
      normalizeWhitespace(c.textContent || ''),
    );
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }

  if (headers.length === 0 && rows.length === 0) return null;
  return { type: 'table', headers, rows };
}

function isBlockTag(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (
    /^h[1-6]$/.test(tag) ||
    tag === 'p' ||
    tag === 'blockquote' ||
    tag === 'ul' ||
    tag === 'ol' ||
    tag === 'figure' ||
    tag === 'pre' ||
    tag === 'table' ||
    tag === 'hr' ||
    isCalloutElement(el) ||
    isMathBlockElement(el)
  ) {
    return true;
  }
  return BLOCK_CONTAINER_TAGS.has(tag);
}

interface InlineContext {
  flags: TokenFlagMask;
  linkUrl?: string;
  footnoteId?: string;
}

/**
 * Walk a DOM subtree into structured `RawBlock[]`.
 * Used directly by `ingestHtml` (after Defuddle/Readability) and `ingestEpub`.
 */
export function extractBlocksFromRoot(
  root: Element,
  opts: { baseUrl?: string; footnotes: Record<string, FootnoteDef> },
): RawBlock[] {
  const blocks: RawBlock[] = [];

  function resolveLink(rawHref: string | null): { linkUrl?: string; footnoteId?: string } {
    if (!rawHref) return {};
    const trimmed = rawHref.trim();
    if (!trimmed) return {};

    const hashIdx = trimmed.indexOf('#');
    let footnoteId: string | undefined;
    if (hashIdx !== -1) {
      const frag = trimmed.slice(hashIdx + 1).trim();
      if (frag && opts.footnotes[frag]) {
        footnoteId = frag;
      }
    }

    // In-page anchors (#S4.F6) point at the original page, not the reader
    const resolved =
      trimmed.startsWith('#') && opts.baseUrl && /^https?:/i.test(opts.baseUrl)
        ? `${opts.baseUrl.split('#')[0]}${trimmed}`
        : safeLinkUrl(trimmed, opts.baseUrl);
    return { linkUrl: resolved || undefined, footnoteId };
  }

  function emitStandaloneImage(img: Element): void {
    const rawSrc = img.getAttribute('src')?.trim() || '';
    const src = safeImageUrl(rawSrc, opts.baseUrl);
    if (!src) return;
    blocks.push({
      type: 'figure',
      src,
      alt: img.getAttribute('alt') || '',
    });
  }

  function collectInlineNode(
    node: Node,
    buf: InlineBuffer,
    ctx: InlineContext,
    onBlockFlush?: () => void,
  ): void {
    if (node.nodeType === 3 /* TEXT_NODE */) {
      buf.append(node.textContent || '', ctx.flags, ctx.linkUrl, ctx.footnoteId);
      return;
    }
    if (node.nodeType !== 1 /* ELEMENT_NODE */) return;

    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;

    if (tag === 'br') {
      buf.appendBreak(ctx.flags, ctx.linkUrl, ctx.footnoteId);
      return;
    }

    if (tag === 'img') {
      onBlockFlush?.();
      emitStandaloneImage(el);
      return;
    }

    if (isMathBlockElement(el)) {
      onBlockFlush?.();
      const tex = (el.textContent || '').trim();
      if (tex) blocks.push({ type: 'math-block', tex });
      return;
    }

    if (isInlineMathElement(el)) {
      const tex = (el.textContent || '').trim();
      if (tex) {
        // One whitespace-free token; TeX spaces are not meaningful in the linear form
        const unit = el.getAttribute('data-linear') || tex.replace(/\s+/g, '');
        buf.append(unit, ctx.flags | TokenFlag.Math, ctx.linkUrl, ctx.footnoteId);
      }
      return;
    }

    let nextFlags = ctx.flags;
    let nextLinkUrl = ctx.linkUrl;
    let nextFootnoteId = ctx.footnoteId;

    if (tag === 'b' || tag === 'strong') {
      nextFlags |= TokenFlag.Bold;
    } else if (tag === 'i' || tag === 'em') {
      nextFlags |= TokenFlag.Italic;
    } else if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') {
      nextFlags |= TokenFlag.Code;
    } else if (tag === 's' || tag === 'del' || tag === 'strike') {
      nextFlags |= TokenFlag.Strike;
    } else if (tag === 'sup') {
      nextFlags |= TokenFlag.Sup;
    } else if (tag === 'sub') {
      nextFlags |= TokenFlag.Sub;
    } else if (tag === 'a') {
      const explicitFnId = el.getAttribute('data-nova-footnote')?.trim();
      const linkInfo = resolveLink(el.getAttribute('href'));
      const fnId = explicitFnId || linkInfo.footnoteId;
      // A footnote mark opens its note; as a link it would turn the word it hangs on
      // into a link to the original page
      if (fnId) nextFootnoteId = fnId;
      else if (linkInfo.linkUrl) nextLinkUrl = linkInfo.linkUrl;
    }

    const nextCtx: InlineContext = {
      flags: nextFlags,
      linkUrl: nextLinkUrl,
      footnoteId: nextFootnoteId,
    };

    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1 && isBlockTag(child as Element)) {
        onBlockFlush?.();
        walkElement(child as Element);
      } else {
        collectInlineNode(child, buf, nextCtx, onBlockFlush);
      }
    }
  }

  function walkSimpleTextBlock(
    el: Element,
    emit: (inlines: InlineSpan[]) => void,
  ): void {
    const buf = new InlineBuffer();
    const flush = () => {
      if (buf.hasContent()) {
        emit(buf.finalize());
      } else {
        buf.finalize();
      }
    };

    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1 && isBlockTag(child as Element)) {
        flush();
        walkElement(child as Element);
      } else {
        collectInlineNode(child, buf, { flags: TokenFlag.None }, flush);
      }
    }
    flush();
  }

  function walkQuoteOrCallout(
    el: Element,
    kind: 'blockquote' | 'callout',
    calloutKind?: string,
  ): void {
    const buf = new InlineBuffer();
    const flush = () => {
      if (buf.hasContent()) {
        const inlines = buf.finalize();
        if (kind === 'callout') {
          blocks.push({ type: 'callout', ...(calloutKind ? { calloutKind } : {}), inlines });
        } else {
          blocks.push({ type: 'blockquote', inlines });
        }
      } else {
        buf.finalize();
      }
    };

    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) {
        const childEl = child as Element;
        const tag = childEl.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;

        if (tag === 'p' || tag === 'div' || tag === 'section') {
          flush();
          walkQuoteOrCallout(childEl, kind, calloutKind);
          continue;
        }
        if (isBlockTag(childEl)) {
          flush();
          walkElement(childEl);
          continue;
        }
      }
      collectInlineNode(child, buf, { flags: TokenFlag.None }, flush);
    }
    flush();
  }

  function walkListItem(li: Element, ordered: boolean, index: number, depth: number): void {
    const buf = new InlineBuffer();
    const flush = () => {
      if (buf.hasContent()) {
        blocks.push({
          type: 'list-item',
          ordered,
          index,
          depth,
          inlines: buf.finalize(),
        });
      } else {
        buf.finalize();
      }
    };

    for (const child of Array.from(li.childNodes)) {
      if (child.nodeType === 1) {
        const childEl = child as Element;
        const tag = childEl.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;

        if (tag === 'ul' || tag === 'ol') {
          flush();
          walkList(childEl, tag === 'ol', depth + 1);
          continue;
        }
        if (tag === 'p' || tag === 'div') {
          // Check if the inner <p>/<div> contains nested lists
          if (childEl.querySelector('ul, ol')) {
            for (const grand of Array.from(childEl.childNodes)) {
              if (grand.nodeType === 1) {
                const gTag = (grand as Element).tagName.toLowerCase();
                if (gTag === 'ul' || gTag === 'ol') {
                  flush();
                  walkList(grand as Element, gTag === 'ol', depth + 1);
                  continue;
                }
              }
              collectInlineNode(grand, buf, { flags: TokenFlag.None }, flush);
            }
            flush();
            continue;
          }
          for (const grand of Array.from(childEl.childNodes)) {
            collectInlineNode(grand, buf, { flags: TokenFlag.None }, flush);
          }
          flush();
          continue;
        }
        if (isBlockTag(childEl)) {
          flush();
          walkElement(childEl);
          continue;
        }
      }
      collectInlineNode(child, buf, { flags: TokenFlag.None }, flush);
    }
    flush();
  }

  function walkList(listEl: Element, ordered: boolean, depth: number): void {
    let nextIndex = 1;
    if (ordered) {
      const startAttr = listEl.getAttribute('start');
      if (startAttr) {
        const parsed = parseInt(startAttr, 10);
        if (Number.isFinite(parsed)) nextIndex = parsed;
      }
    }

    for (const child of Array.from(listEl.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        walkList(child, tag === 'ol', depth + 1);
        continue;
      }
      if (tag !== 'li') continue;

      if (ordered) {
        const valAttr = child.getAttribute('value');
        if (valAttr) {
          const parsed = parseInt(valAttr, 10);
          if (Number.isFinite(parsed)) nextIndex = parsed;
        }
      }

      const itemIndex = nextIndex++;
      walkListItem(child, ordered, itemIndex, depth);
    }
  }

  function walkContainer(container: Element): void {
    const buf = new InlineBuffer();
    const flush = () => {
      if (buf.hasContent()) {
        blocks.push({ type: 'paragraph', inlines: buf.finalize() });
      } else {
        buf.finalize();
      }
    };

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 1) {
        const el = child as Element;
        if (SKIP_TAGS.has(el.tagName.toLowerCase())) continue;
        if (isBlockTag(el)) {
          flush();
          walkElement(el);
          continue;
        }
      }
      collectInlineNode(child, buf, { flags: TokenFlag.None }, flush);
    }
    flush();
  }

  function walkElement(el: Element): void {
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;

    if (isMathBlockElement(el)) {
      const tex = (el.textContent || '').trim();
      if (tex) blocks.push({ type: 'math-block', tex });
      return;
    }

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]) as 1 | 2 | 3 | 4 | 5 | 6;
      walkSimpleTextBlock(el, (inlines) => {
        blocks.push({ type: 'heading', level, inlines });
      });
      return;
    }

    if (tag === 'p') {
      walkSimpleTextBlock(el, (inlines) => {
        blocks.push({ type: 'paragraph', inlines });
      });
      return;
    }

    if (tag === 'blockquote') {
      walkQuoteOrCallout(el, 'blockquote');
      return;
    }

    if (isCalloutElement(el)) {
      walkQuoteOrCallout(el, 'callout', extractCalloutKind(el));
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      walkList(el, tag === 'ol', 0);
      return;
    }

    if (tag === 'figure') {
      const img = el.querySelector('img');
      if (img) {
        const rawSrc = img.getAttribute('src')?.trim() || '';
        const src = safeImageUrl(rawSrc, opts.baseUrl);
        if (src) {
          // The figure's own caption, not a sub-figure's "(a)" caption
          const figcaption = el.querySelector(':scope > figcaption') ?? el.querySelector('figcaption');
          const captionText = figcaption ? normalizeWhitespace(figcaption.textContent || '') : '';
          blocks.push({
            type: 'figure',
            src,
            alt: img.getAttribute('alt') || '',
            ...(captionText ? { captionText } : {}),
          });
        }
        return;
      }
      // Figure without <img> (e.g. wrapping a <pre> or <table>)
      walkContainer(el);
      return;
    }

    if (tag === 'img') {
      emitStandaloneImage(el);
      return;
    }

    if (tag === 'pre') {
      const codeEl = el.querySelector('code');
      const rawCode = (codeEl ?? el).textContent ?? '';
      const code = rawCode.replace(/^\n+|\n+$/g, '');
      if (code.trim().length > 0) {
        blocks.push({
          type: 'code-block',
          language: extractCodeLanguage(el),
          code,
        });
      }
      return;
    }

    if (tag === 'table') {
      const tableBlock = extractTableBlock(el);
      if (tableBlock) blocks.push(tableBlock);
      return;
    }

    if (tag === 'hr') {
      blocks.push({ type: 'hr' });
      return;
    }

    walkContainer(el);
  }

  walkContainer(root);
  return blocks;
}

/**
 * Fallback heuristic for short or non-standard articles (< 40 words from Defuddle & Readability).
 * Scores candidate containers by prose density so a tiny teaser `<article>` never shadows `<main>`.
 */
function findBestContentContainer(doc: Document): Element {
  const cloneBody = doc.body.cloneNode(true) as Element;
  for (const noise of Array.from(cloneBody.querySelectorAll('script, style, noscript, iframe, template, nav'))) {
    noise.remove();
  }

  const candidates = Array.from(
    cloneBody.querySelectorAll(
      'main, [role="main"], article, [role="article"], .post-content, .article-content, .entry-content, .markdown-body, section, div',
    ),
  );
  candidates.push(cloneBody);

  let bestEl: Element = cloneBody;
  let bestScore = -1;

  for (const cand of candidates) {
    const totalWords = countWords(cand);
    if (totalWords === 0) continue;

    const proseEls = Array.from(cand.querySelectorAll('p, li, blockquote, pre, h1, h2, h3, h4, h5, h6'));
    let proseWords = 0;
    for (const p of proseEls) {
      proseWords += countWords(p);
    }

    let linkWords = 0;
    for (const a of Array.from(cand.querySelectorAll('a'))) {
      linkWords += countWords(a);
    }

    const linkDensity = totalWords > 0 ? linkWords / totalWords : 0;
    // Penalize pure navigation/link-heavy containers
    const densityPenalty = linkDensity > 0.65 ? 0.3 : 1;
    const baseScore = (proseWords > 0 ? proseWords * 1.5 : totalWords) * densityPenalty;
    // Slight preference for specific semantic containers over generic <body> on ties
    const specificityBonus = cand !== cloneBody ? 0.5 : 0;
    const score = baseScore + specificityBonus;

    if (score > bestScore) {
      bestScore = score;
      bestEl = cand;
    }
  }

  return bestEl;
}

function encodeMathForExtractors(
  root: Element,
  ownerDoc: Document,
  mathTable: Record<string, string>,
): void {
  const mathEls = Array.from(root.querySelectorAll('nova-math'));
  for (const el of mathEls) {
    const tex = (el.textContent || '').trim();
    const isBlock = el.getAttribute('data-display') === 'block';
    const mathMl = el.getAttribute('data-mathml') || '';
    const linear = el.getAttribute('data-linear') || '';
    if (mathMl) {
      if (isBlock) mathTable[`block:${tex}`] = mathMl;
      else if (linear) mathTable[linear] = mathMl;
    }
    if (isBlock) {
      const pre = ownerDoc.createElement('pre');
      pre.setAttribute('data-lang', 'nova-math-block');
      pre.textContent = tex;
      el.parentNode?.replaceChild(pre, el);
    } else {
      const code = ownerDoc.createElement('code');
      code.setAttribute('data-lang', 'nova-math-inline');
      // Inline formulas travel as their linear form (one token, no whitespace)
      code.textContent = linear || tex;
      el.parentNode?.replaceChild(code, el);
    }
  }
}

/**
 * Defuddle deletes elements whose class looks like clutter, which includes arXiv /
 * LaTeXML cross-references (`a.ltx_ref`): "Figure 6", "Section 4.2" and every
 * author-year citation vanish, leaving "in , as" or "( ; ; )". In-page links carry
 * no styling we need, so drop their classes (and their children's) before extraction.
 */
function protectInPageReferences(root: Element): void {
  // Bibliography citations become plain text ("(Christiano et al., 2017; …)") so our
  // own citation detection can hide them; otherwise Defuddle renumbers them as footnotes.
  for (const a of Array.from(root.querySelectorAll('a[href^="#bib"], cite a[href^="#"]'))) {
    if (a.hasAttribute('data-nova-footnote')) continue;
    a.replaceWith(a.ownerDocument.createTextNode(a.textContent ?? ''));
  }
  for (const c of Array.from(root.querySelectorAll('cite[class]'))) {
    c.removeAttribute('class');
  }
  // Defuddle also drops anything classed like "appendix", but appendices are real
  // content (arXiv: `section.ltx_appendix` holds most figures and details).
  // Same for the appendix headings and their "Appendix A" labels.
  for (const el of Array.from(root.querySelectorAll('[class*="appendix" i]'))) {
    el.setAttribute('class', (el.getAttribute('class') || '').replace(/\S*appendix\S*/gi, '').trim());
  }
  for (const a of Array.from(root.querySelectorAll('a[href^="#"]'))) {
    a.removeAttribute('class');
    for (const child of Array.from(a.querySelectorAll('[class]'))) {
      child.removeAttribute('class');
    }
  }
}

/**
 * arXiv / LaTeXML footnotes sit inline, right where they are referenced, with no link:
 * `span.ltx_note.ltx_role_footnote > sup.ltx_note_mark + … .ltx_note_content`. Left
 * alone, the note text is read as part of the sentence. Register each note and leave
 * only a superscript marker linking to it, which the ordinary footnote path picks up.
 * The marker is a class-less `#nova-note-N` link on purpose: Defuddle deletes by class
 * and rewrites links that look like footnotes (`#fn…`, `#footnote…`) or carry data
 * attributes it doesn't know.
 */
export function extractInlineNotes(root: Element, footnotes: Record<string, FootnoteDef>): void {
  const doc = root.ownerDocument;
  let n = 0;
  for (const note of Array.from(root.querySelectorAll('span.ltx_note.ltx_role_footnote'))) {
    const content = note.querySelector('.ltx_note_content');
    if (!content) continue;
    const label = note.querySelector('.ltx_note_mark')?.textContent?.trim() ?? '';
    const body = content.cloneNode(true) as Element;
    for (const el of Array.from(body.querySelectorAll('.ltx_note_mark, .ltx_tag_note, .ltx_note_type'))) {
      el.remove();
    }
    const text = (body.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    let id = `nova-note-${++n}`;
    while (footnotes[id]) id = `nova-note-${++n}`;
    footnotes[id] = { id, label: label || String(n), text };

    const sup = doc.createElement('sup');
    const a = doc.createElement('a');
    a.setAttribute('href', `#${id}`);
    a.setAttribute('data-nova-footnote', id);
    a.textContent = label || String(n);
    sup.appendChild(a);
    note.replaceWith(sup);

    // "environment¹." -> "environment.¹": the reader draws a mark that ends its word
    const next = sup.nextSibling;
    const punct = next?.nodeType === 3 ? /^[.,;:!?]+/.exec(next.textContent ?? '')?.[0] : undefined;
    if (next && punct) {
      next.textContent = (next.textContent ?? '').slice(punct.length);
      sup.before(doc.createTextNode(punct));
    }
  }
}

interface AnchorTarget {
  id: string;
  kind: 'figure' | 'heading' | 'other';
  signature: string;
}

function compactText(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase();
}

/**
 * Collect the targets of in-page links (#S4.F6, #sec-2 …) with a text signature
 * (figure caption, heading text, or leading text). Extractors often strip ids, so
 * targets are matched to blocks by this text afterwards. Generic, not site-specific.
 */
function collectAnchorTargets(root: Element, doc: Document): AnchorTarget[] {
  const ids = new Set<string>();
  for (const a of Array.from(root.querySelectorAll('a[href^="#"]'))) {
    if (a.hasAttribute('data-nova-footnote')) continue;
    const raw = (a.getAttribute('href') || '').slice(1).trim();
    if (!raw) continue;
    try {
      ids.add(decodeURIComponent(raw));
    } catch {
      ids.add(raw);
    }
  }
  const out: AnchorTarget[] = [];
  for (const id of ids) {
    const el = doc.getElementById(id);
    if (!el) continue;
    // Sections (which may contain figures) are identified by their own heading first
    const heading = el.matches('h1, h2, h3, h4, h5, h6')
      ? el
      : el.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6');
    const figure = el.matches('figure, table')
      ? el
      : !heading
        ? el.querySelector(':scope > figure, :scope > table')
        : null;
    if (figure) {
      const caption =
        figure.querySelector(':scope > figcaption, :scope > caption') ??
        figure.querySelector('figcaption, caption');
      const sig = compactText(caption?.textContent || '').slice(0, 48);
      if (sig.length >= 6) out.push({ id, kind: 'figure', signature: sig });
      continue;
    }
    if (heading) {
      const sig = compactText(heading.textContent || '').slice(0, 48);
      if (sig.length >= 2) out.push({ id, kind: 'heading', signature: sig });
      continue;
    }
    const sig = compactText(el.textContent || '').slice(0, 48);
    if (sig.length >= 12) out.push({ id, kind: 'other', signature: sig });
  }
  return out;
}

function blockSearchText(b: RawBlock): string {
  switch (b.type) {
    case 'figure':
      return compactText(b.captionText || b.alt || '');
    case 'table':
      return compactText([...b.headers, ...b.rows.flat()].join(' '));
    case 'code-block':
      return compactText(b.code);
    case 'math-block':
      return compactText(b.tex);
    case 'hr':
      return '';
    default:
      return compactText(b.inlines.map((s) => s.text).join(''));
  }
}

function matchAnchorTargets(targets: AnchorTarget[], blocks: RawBlock[]): Record<string, number> {
  const anchors: Record<string, number> = {};
  if (targets.length === 0) return anchors;
  const texts = blocks.map(blockSearchText);
  for (const t of targets) {
    const prefer = (i: number) =>
      t.kind === 'figure' ? blocks[i].type === 'figure' : t.kind === 'heading' ? blocks[i].type === 'heading' : true;
    let idx = texts.findIndex((x, i) => prefer(i) && x.startsWith(t.signature));
    if (idx < 0) idx = texts.findIndex((x) => x.startsWith(t.signature));
    if (idx < 0 && t.signature.length >= 16) idx = texts.findIndex((x) => x.includes(t.signature));
    if (idx >= 0) anchors[t.id] = idx;
  }
  return anchors;
}

const BOLD_CLASS_RE = /(?:^|[\s_-])(?:font[_-]?)?bold(?:face)?(?:$|[\s_-])/i;
const ITALIC_CLASS_RE = /(?:^|[\s_-])(?:font[_-]?)?(?:italic|emph)(?:$|[\s_-])/i;

/**
 * Many sites (arXiv/LaTeXML: `span.ltx_font_bold`, `span.ltx_font_italic`) mark emphasis
 * with classes or inline styles instead of <strong>/<em>. Those classes don't survive
 * extraction, so wrap such content in real <strong>/<em> elements first.
 */
function normalizeStyledEmphasis(root: Element, doc: Document): void {
  for (const el of Array.from(root.querySelectorAll('span[class], span[style], div[class*="bold" i]'))) {
    const cls = el.getAttribute('class') || '';
    const style = (el.getAttribute('style') || '').toLowerCase();
    const bold = BOLD_CLASS_RE.test(cls) || /font-weight\s*:\s*(?:bold|bolder|[6-9]00)/.test(style);
    const italic = ITALIC_CLASS_RE.test(cls) || /font-style\s*:\s*(?:italic|oblique)/.test(style);
    if (!bold && !italic) continue;
    if (!el.textContent?.trim()) continue;
    let inner: Element = el;
    for (const tag of [bold ? 'strong' : '', italic ? 'em' : ''].filter(Boolean)) {
      const wrapper = doc.createElement(tag);
      while (inner.firstChild) wrapper.appendChild(inner.firstChild);
      inner.appendChild(wrapper);
      inner = wrapper;
    }
  }
}

/** id / class names of reader-comment containers (blog engines, Disqus, news sites) */
const COMMENT_CONTAINER_RE =
  /^(?:comments?|comment-?list|commentlist|comments?-(?:area|section|wrapper|container|block)|disqus_thread|responses|reader-comments)$/i;
const COMMENT_HEADING_RE = /^(?:\d+\s+)?(?:comments?|responses?|replies|reader comments|join the discussion|leave a (?:reply|comment)|(?:\d+|one|two|three)\s+thoughts? on\b)/i;

function isCommentContainer(el: Element): boolean {
  if (el.id && COMMENT_CONTAINER_RE.test(el.id)) return true;
  for (const c of Array.from(el.classList)) if (COMMENT_CONTAINER_RE.test(c)) return true;
  return false;
}

/**
 * Gives reader-comment sections a "Comments" heading when they have none, so the reader
 * can find and collapse them. Most extractors drop comments anyway; this matters when
 * one keeps them. Containers holding most of the page are wrappers, not comments.
 */
export function labelCommentSections(root: Element, doc: Document): void {
  const totalWords = countWords(root);
  const found: Element[] = [];
  for (const el of Array.from(root.querySelectorAll('[id], [class]'))) {
    if (!isCommentContainer(el)) continue;
    if (found.some((outer) => outer.contains(el))) continue;
    found.push(el);
  }
  for (const el of found) {
    const words = countWords(el);
    if (words < 10 || words > totalWords * 0.6) continue;
    const firstHeading = el.querySelector('h1, h2, h3, h4, h5, h6');
    if (firstHeading && COMMENT_HEADING_RE.test(normalizeWhitespace(firstHeading.textContent ?? ''))) continue;
    const h = doc.createElement('h2');
    h.textContent = 'Comments';
    el.insertBefore(h, el.firstChild);
  }
}

/** The URL relative links resolve against: the page's own `<base>` (itself relative to the page), else the page URL */
function pageBaseUrl(url: string | undefined, baseHref: string | undefined): string | undefined {
  const usable = (u: string | undefined) => {
    if (!u) return undefined;
    try {
      const parsed = new URL(u);
      return /^https?:$/.test(parsed.protocol) ? parsed.href : undefined;
    } catch {
      return undefined;
    }
  };
  const page = usable(url);
  if (baseHref) {
    try {
      const resolved = usable(page ? new URL(baseHref, page).href : baseHref);
      if (resolved) return resolved;
    } catch {
      // fall through to the page URL
    }
  }
  return page;
}

const BASE_TAG_RE = /<base\b[^>]*>/gi;

/**
 * Take `<base>` elements out of an HTML string, returning the first one's href. A page with a CSP
 * `base-uri 'none'` (the web build) would log a violation for every `<base>` a DOMParser document
 * meets and ignore it anyway; `absolutizeUrls` applies it instead.
 */
export function takeBaseHref(html: string): { html: string; baseHref?: string } {
  let baseHref: string | undefined;
  const out = html.replace(BASE_TAG_RE, (tag) => {
    if (baseHref === undefined) {
      const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
      const href = m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
      if (href) baseHref = href;
    }
    return '';
  });
  return baseHref === undefined && out === html ? { html } : { html: out, baseHref };
}

function absolutize(value: string, base: string): string {
  const v = value.trim();
  if (!v || v.startsWith('#') || /^(?:data|blob|mailto|tel|javascript):/i.test(v)) return value;
  try {
    return new URL(v, base).href;
  } catch {
    return value;
  }
}

/**
 * Make relative `href` / `src` / `srcset` / `poster` URLs absolute against `base`, so extraction
 * (Defuddle, Readability, our own walk) never depends on the parsing document's base URL. In-page
 * `#fragment` links stay as written (footnotes and cross-references rely on them).
 */
export function absolutizeUrls(root: ParentNode, base: string): void {
  for (const el of Array.from(root.querySelectorAll('[href], [src], [srcset], [poster]'))) {
    for (const attr of ['href', 'src', 'poster']) {
      const v = el.getAttribute(attr);
      if (v !== null) {
        const next = absolutize(v, base);
        if (next !== v) el.setAttribute(attr, next);
      }
    }
    const srcset = el.getAttribute('srcset');
    if (srcset && !/data:/i.test(srcset)) {
      const next = srcset
        .split(',')
        .map((part) => {
          const [url, ...desc] = part.trim().split(/\s+/);
          return url ? [absolutize(url, base), ...desc].join(' ') : '';
        })
        .filter(Boolean)
        .join(', ');
      if (next !== srcset) el.setAttribute('srcset', next);
    }
  }
}

export function ingestHtml(
  html: string,
  opts: {
    url?: string;
    title?: string;
    sourceType?: SourceType;
    preExtractedFootnotes?: Record<string, FootnoteDef>;
  },
): RawIngestResult {
  const parser = new DOMParser();
  const based = takeBaseHref(html);
  const parsedDoc = parser.parseFromString(based.html, 'text/html');
  const pageBase = pageBaseUrl(opts.url, based.baseHref);
  if (pageBase) absolutizeUrls(parsedDoc, pageBase);
  const rootEl = parsedDoc.body ?? parsedDoc.documentElement;

  deduplicateMathElements(rootEl, parsedDoc);
  promoteNoscriptImages(rootEl, parsedDoc);
  normalizeAndCleanImages(rootEl, opts.url);

  const discoveredFootnotes = extractFootnotes(rootEl, parsedDoc, rootEl);
  const footnotes: Record<string, FootnoteDef> = {
    ...discoveredFootnotes,
    ...(opts.preExtractedFootnotes ?? {}),
  };

  const mathTable: Record<string, string> = {};
  encodeMathForExtractors(rootEl, parsedDoc, mathTable);
  removePageFurniture(rootEl);
  compactAuthors(rootEl);
  extractInlineNotes(rootEl, footnotes);
  protectInPageReferences(rootEl);
  normalizeStyledEmphasis(rootEl, parsedDoc);
  normalizeBibliography(rootEl);
  labelCommentSections(rootEl, parsedDoc);
  const anchorTargets = collectAnchorTargets(rootEl, parsedDoc);

  let chosenRoot: Element = parsedDoc.body ?? rootEl;
  let extractedTitle: string | undefined;
  let extractedAuthor: string | undefined;
  let extractedSiteName: string | undefined;

  if (opts.sourceType !== 'selection') {
    let defuddleBody: Element | null = null;
    let defuddleWords = 0;

    try {
      const defuddleDoc = parsedDoc.cloneNode(true) as Document;
      const defuddleRes = new DefuddleCtor(defuddleDoc, { url: opts.url }).parse();
      extractedTitle = defuddleRes.title?.trim() || undefined;
      extractedAuthor = defuddleRes.author?.trim() || undefined;
      extractedSiteName = defuddleRes.site?.trim() || undefined;
      if (defuddleRes.content) {
        const parsedContent = parser.parseFromString(defuddleRes.content, 'text/html');
        defuddleBody = parsedContent.body;
        defuddleWords = countWords(defuddleBody);
      }
    } catch {
      // Fallback to Readability / heuristic below
    }

    if (defuddleWords >= MIN_ARTICLE_WORDS && defuddleBody) {
      chosenRoot = defuddleBody;
    } else {
      let readabilityBody: Element | null = null;
      let readabilityWords = 0;

      try {
        const readDoc = parsedDoc.cloneNode(true) as Document;
        const readRes = new Readability(readDoc).parse();
        if (readRes) {
          extractedTitle = extractedTitle || readRes.title?.trim() || undefined;
          extractedAuthor = extractedAuthor || readRes.byline?.trim() || undefined;
          extractedSiteName = extractedSiteName || readRes.siteName?.trim() || undefined;
          if (readRes.content) {
            const parsedContent = parser.parseFromString(readRes.content, 'text/html');
            readabilityBody = parsedContent.body;
            readabilityWords = countWords(readabilityBody);
          }
        }
      } catch {
        // Fallback to heuristic container below
      }

      if (readabilityWords >= MIN_ARTICLE_WORDS && readabilityBody) {
        chosenRoot = readabilityBody;
      } else {
        const bestContainer = findBestContentContainer(parsedDoc);
        const fallbackWords = countWords(bestContainer);

        if (fallbackWords >= readabilityWords && fallbackWords >= defuddleWords) {
          chosenRoot = bestContainer;
        } else if (readabilityWords >= defuddleWords && readabilityBody) {
          chosenRoot = readabilityBody;
        } else if (defuddleBody) {
          chosenRoot = defuddleBody;
        } else {
          chosenRoot = bestContainer;
        }
      }
    }
  }

  const metaAuthor =
    parsedDoc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || undefined;
  const metaSite =
    parsedDoc.querySelector('meta[property="og:site_name"]')?.getAttribute('content')?.trim() ||
    undefined;
  const docTitle = parsedDoc.title?.trim() || parsedDoc.querySelector('h1')?.textContent?.trim();

  const explicitTitle =
    opts.title && opts.title !== 'Untitled article' && opts.title !== 'Selected passage'
      ? opts.title
      : undefined;
  const title =
    explicitTitle ||
    extractedTitle ||
    docTitle ||
    opts.title ||
    (opts.sourceType === 'selection' ? 'Selected passage' : 'Untitled article');

  const blocks = extractBlocksFromRoot(chosenRoot, {
    baseUrl: opts.url,
    footnotes,
  });

  return {
    meta: {
      sourceType: opts.sourceType ?? 'webpage',
      ...(opts.url ? { url: opts.url } : {}),
      title,
      ...(extractedAuthor || metaAuthor ? { author: extractedAuthor || metaAuthor } : {}),
      ...(extractedSiteName || metaSite ? { siteName: extractedSiteName || metaSite } : {}),
    },
    blocks,
    footnotes,
    anchors: matchAnchorTargets(anchorTargets, blocks),
    ...(Object.keys(mathTable).length > 0 ? { math: mathTable } : {}),
  };
}
