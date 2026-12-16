import type { FootnoteDef } from '../shared/types';
import { linearizeMathMl, mathKey, sanitizeMathMl } from './mathml';

const TINY_IMAGE_MIN_PX = 64;
const TRACKER_SRC_PATTERN = /tracking|pixel|spacer|avatar/i;
const PLACEHOLDER_SRC_PATTERN =
  /^data:image\/(?:gif|svg\+xml);base64,|placeholder|blank\.(?:gif|png)|spacer\.(?:gif|png)|spinner/i;

const BLOCK_MATH_SELECTOR =
  '.katex-display, .MathJax_Display, mjx-container[display="true"], math[display="block"]';
const INLINE_MATH_SELECTOR = '.katex, .MathJax, mjx-container, math';

const FOOTNOTE_ANCHOR_SELECTOR =
  'a[href^="#fn"], a[href^="#note"], a[href^="#cite"], a[role="doc-noteref"], sup a[href^="#"]';

/**
 * Resolve a potentially relative URL against a base URI, leaving fragment-only
 * or special-scheme URLs intact and avoiding `about:blank` corruption.
 */
export function resolveUrl(rawUrl: string, baseUri?: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('javascript:')
  ) {
    return trimmed;
  }
  if (!baseUri || baseUri === 'about:blank') {
    return trimmed;
  }
  try {
    return new URL(trimmed, baseUri).href;
  } catch {
    return trimmed;
  }
}

/**
 * Pick the highest-resolution candidate URL from a `srcset` / `data-srcset` attribute.
 */
export function pickLargestFromSrcset(srcset: string): string | null {
  const trimmed = srcset.trim();
  if (!trimmed) return null;

  // Split candidates on commas that are not inside a data: URI payload
  const candidates: string[] = [];
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === ',') {
      const rest = trimmed.slice(i + 1).trimStart();
      if (!trimmed.slice(start, i).trim().startsWith('data:') || /^(?:https?:|\/|\.|[a-z0-9_-])/i.test(rest)) {
        candidates.push(trimmed.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = trimmed.slice(start).trim();
  if (tail) candidates.push(tail);

  let bestUrl: string | null = null;
  let bestScore = -1;

  for (const cand of candidates) {
    if (!cand) continue;
    const parts = cand.split(/\s+/);
    const url = parts[0];
    if (!url || PLACEHOLDER_SRC_PATTERN.test(url)) continue;

    let score = 1;
    const descriptor = parts[1];
    if (descriptor) {
      if (descriptor.endsWith('w')) {
        const w = parseFloat(descriptor.slice(0, -1));
        if (Number.isFinite(w)) score = w;
      } else if (descriptor.endsWith('x')) {
        const x = parseFloat(descriptor.slice(0, -1));
        if (Number.isFinite(x)) score = x * 1000;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestUrl = url;
    }
  }

  return bestUrl;
}

function extractMathTex(el: Element): string {
  const annotation = el.querySelector(
    'annotation[encoding="application/x-tex"], annotation[encoding*="tex"]',
  );
  const annotationText = annotation?.textContent?.trim();
  if (annotationText) return annotationText;

  const dataLatex =
    el.getAttribute('data-latex')?.trim() ||
    el.querySelector('[data-latex]')?.getAttribute('data-latex')?.trim();
  if (dataLatex) return dataLatex;

  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  // MathJax v2 often places a sibling <script type="math/tex"> right after .MathJax
  const nextSib = el.nextElementSibling;
  if (nextSib?.tagName.toLowerCase() === 'script') {
    const scriptType = nextSib.getAttribute('type') || '';
    if (scriptType.startsWith('math/tex')) {
      const scriptTex = nextSib.textContent?.trim();
      if (scriptTex) return scriptTex;
    }
  }

  // Fallback to MathML layer on KaTeX so visual + MathML layers never duplicate
  const mathml = el.querySelector('.katex-mathml');
  if (mathml?.textContent?.trim()) {
    return mathml.textContent.trim();
  }

  return el.textContent?.trim() || '';
}

function replaceMathElement(el: Element, doc: Document, display: 'block' | 'inline'): void {
  const tex = extractMathTex(el);
  const novaMath = doc.createElement('nova-math');
  novaMath.setAttribute('data-display', display);
  novaMath.textContent = tex;
  // Keep a readable linear form and a sanitized MathML copy so the reader can render
  // the formula instead of raw TeX (read back by ingestHtml into doc.math).
  const mathEl = el.localName.toLowerCase() === 'math' ? el : el.querySelector('math');
  if (mathEl) {
    const mathMl = sanitizeMathMl(mathEl);
    const linear = mathKey(linearizeMathMl(mathEl));
    if (mathMl) novaMath.setAttribute('data-mathml', mathMl);
    if (linear) novaMath.setAttribute('data-linear', linear);
  }
  el.parentNode?.replaceChild(novaMath, el);
}

/**
 * Deduplicate KaTeX / MathJax / MathML dual-layer DOM nodes into `<nova-math>` tags.
 * Block containers are replaced first so nested `.katex` / `<math>` nodes are detached cleanly.
 */
export function deduplicateMathElements(root: Element, ownerDoc: Document): void {
  const blockNodes = Array.from(root.querySelectorAll(BLOCK_MATH_SELECTOR));
  for (const el of blockNodes) {
    if (!root.contains(el)) continue;
    replaceMathElement(el, ownerDoc, 'block');
  }

  const inlineNodes = Array.from(root.querySelectorAll(INLINE_MATH_SELECTOR));
  for (const el of inlineNodes) {
    if (!root.contains(el)) continue;
    replaceMathElement(el, ownerDoc, 'inline');
  }
}

/**
 * Promote `<noscript><img ...></noscript>` fallbacks before stripping `<noscript>`.
 */
export function promoteNoscriptImages(root: Element, ownerDoc: Document): void {
  const noscripts = Array.from(root.querySelectorAll('noscript'));
  for (const ns of noscripts) {
    const parent = ns.parentNode;
    if (!parent) continue;

    let imgs = Array.from(ns.querySelectorAll('img'));
    if (imgs.length === 0 && ns.textContent && /<img\b/i.test(ns.textContent)) {
      const temp = ownerDoc.createElement('div');
      temp.innerHTML = ns.textContent;
      imgs = Array.from(temp.querySelectorAll('img'));
    }

    for (const img of imgs) {
      const imported = img.cloneNode(true) as Element;
      parent.insertBefore(imported, ns);
    }
  }
}

function parsePixelDimension(raw: string | null): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) return 0;
  const val = parseFloat(trimmed);
  return Number.isFinite(val) ? val : 0;
}

function pickBestImageSrc(img: Element): string {
  const dataFull = img.getAttribute('data-full-src')?.trim();
  if (dataFull && !PLACEHOLDER_SRC_PATTERN.test(dataFull)) {
    return dataFull;
  }

  const dataSrcset = img.getAttribute('data-srcset');
  if (dataSrcset) {
    const best = pickLargestFromSrcset(dataSrcset);
    if (best) return best;
  }

  // Inspect <picture> <source> siblings if present
  const parent = img.parentElement;
  if (parent?.tagName.toLowerCase() === 'picture') {
    const sources = Array.from(parent.querySelectorAll('source'));
    for (const source of sources) {
      const sAttr = source.getAttribute('data-srcset') || source.getAttribute('srcset');
      if (sAttr) {
        const best = pickLargestFromSrcset(sAttr);
        if (best) return best;
      }
    }
  }

  const srcset = img.getAttribute('srcset');
  if (srcset) {
    const best = pickLargestFromSrcset(srcset);
    if (best) return best;
  }

  const lazyAttrs = ['data-src', 'data-lazy-src', 'data-original'] as const;
  for (const attr of lazyAttrs) {
    const val = img.getAttribute(attr)?.trim();
    if (val && !PLACEHOLDER_SRC_PATTERN.test(val)) {
      return val;
    }
  }

  return img.getAttribute('src')?.trim() || '';
}

/**
 * Resolve lazy-loaded images, normalize relative URLs, and strip tracking/icon images.
 */
export function normalizeAndCleanImages(root: Element, baseUri?: string): void {
  const imgs = Array.from(root.querySelectorAll('img'));
  let prevImgParent: Element | null = null;
  let prevImgSrc = '';

  for (const img of imgs) {
    const chosenSrc = pickBestImageSrc(img);
    const resolvedSrc = resolveUrl(chosenSrc, baseUri);

    const w = parsePixelDimension(img.getAttribute('width'));
    const h = parsePixelDimension(img.getAttribute('height'));
    const isTiny = (w > 0 && w < TINY_IMAGE_MIN_PX) || (h > 0 && h < TINY_IMAGE_MIN_PX);
    const isTracker = TRACKER_SRC_PATTERN.test(resolvedSrc);

    if (!resolvedSrc || isTiny || isTracker) {
      img.remove();
      continue;
    }

    // Deduplicate adjacent placeholder + promoted <noscript> <img> resolving to same URL
    const prevSib = img.previousElementSibling;
    if (
      prevSib &&
      prevSib.tagName.toLowerCase() === 'img' &&
      img.parentElement === prevImgParent &&
      resolvedSrc === prevImgSrc
    ) {
      img.remove();
      continue;
    }

    img.setAttribute('src', resolvedSrc);
    prevImgParent = img.parentElement;
    prevImgSrc = resolvedSrc;
  }
}

function resolveAnchorUrls(root: Element, baseUri?: string): void {
  const anchors = Array.from(root.querySelectorAll('a[href]'));
  for (const a of anchors) {
    const rawHref = a.getAttribute('href') || '';
    const resolved = resolveUrl(rawHref, baseUri);
    if (resolved) {
      a.setAttribute('href', resolved);
    }
  }
}

function extractFootnoteIdFromHref(href: string): string | null {
  const hashIdx = href.indexOf('#');
  if (hashIdx === -1) return null;
  const rawId = href.slice(hashIdx + 1).trim();
  if (!rawId) return null;
  return rawId;
}

function cleanFootnoteText(target: Element): string {
  const cloned = target.cloneNode(true) as Element;

  // Remove explicit backlink elements before reading text
  const backlinks = Array.from(
    cloned.querySelectorAll('a[role="doc-backlink"], a.footnote-backref, a[href^="#fnref"], a'),
  );
  for (const link of backlinks) {
    const text = link.textContent?.trim() || '';
    const isExplicitBacklink =
      link.getAttribute('role') === 'doc-backlink' ||
      link.classList.contains('footnote-backref') ||
      (link.getAttribute('href') || '').startsWith('#fnref') ||
      /^[↩↑↵^\uFE0E\uFE0F\s]+$/.test(text);
    if (isExplicitBacklink) {
      link.remove();
    }
  }

  const rawText = (cloned.textContent || '').replace(/\s+/g, ' ').trim();
  return rawText.replace(/[↩↑↵\uFE0E\uFE0F\s]+$/g, '').trim();
}

/**
 * Scan footnote reference anchors inside `root`, look up definitions in `lookupDoc`,
 * tag anchors with `data-nova-footnote`, and return extracted `FootnoteDef` records.
 */
export function extractFootnotes(
  root: Element,
  lookupDoc: Document,
  fallbackLookupRoot?: Element,
): Record<string, FootnoteDef> {
  const footnotes: Record<string, FootnoteDef> = {};
  const anchors = Array.from(root.querySelectorAll(FOOTNOTE_ANCHOR_SELECTOR));

  for (const a of anchors) {
    const href = a.getAttribute('href') || '';
    const id = extractFootnoteIdFromHref(href);
    if (!id) continue;

    let decodedId = id;
    try {
      decodedId = decodeURIComponent(id);
    } catch {
      decodedId = id;
    }

    const target =
      lookupDoc.getElementById(id) ||
      (decodedId !== id ? lookupDoc.getElementById(decodedId) : null) ||
      findElementByIdInSubtree(fallbackLookupRoot, id);

    if (!target) continue;

    const text = cleanFootnoteText(target);
    if (!text) continue;

    const label = a.textContent?.trim() || id;
    footnotes[id] = { id, label, text };
    a.setAttribute('data-nova-footnote', id);
  }

  return footnotes;
}

function findElementByIdInSubtree(root: Element | undefined, id: string): Element | null {
  if (!root) return null;
  if (root.id === id) return root;
  const all = root.querySelectorAll('[id]');
  for (const el of Array.from(all)) {
    if (el.id === id) return el;
  }
  return null;
}

function stripNoiseElements(root: Element): void {
  const noise = Array.from(
    root.querySelectorAll('script, style, noscript, iframe, svg:not([role="img"])'),
  );
  for (const el of noise) {
    el.remove();
  }
}

export function captureLiveDom(
  doc: Document,
  opts?: { onlySelection?: boolean },
): {
  html: string;
  url: string;
  title: string;
  isSelection: boolean;
  footnotes: Record<string, FootnoteDef>;
} | null {
  const baseUri = doc.baseURI || doc.URL || undefined;
  const url = doc.URL || '';

  // Check selection when explicitly requested or auto-detecting unless onlySelection === false
  if (opts?.onlySelection !== false) {
    const sel = doc.defaultView?.getSelection();
    const hasRange = Boolean(sel && sel.rangeCount > 0 && !sel.isCollapsed);

    if (hasRange && sel) {
      const range = sel.getRangeAt(0);
      const fragment = range.cloneContents();
      const container = doc.createElement('div');
      container.appendChild(fragment);

      const hasText = (container.textContent?.trim().length ?? 0) > 0;
      const hasImg = container.querySelector('img') !== null;

      if (hasText || hasImg) {
        deduplicateMathElements(container, doc);
        promoteNoscriptImages(container, doc);
        stripNoiseElements(container);
        normalizeAndCleanImages(container, baseUri);
        const footnotes = extractFootnotes(container, doc);
        resolveAnchorUrls(container, baseUri);

        return {
          html: container.innerHTML,
          url,
          title: doc.title || 'Selected passage',
          isSelection: true,
          footnotes,
        };
      }
    }

    if (opts?.onlySelection === true) {
      return null;
    }
  }

  // Full-Page Mode
  const clone = doc.documentElement.cloneNode(true) as HTMLElement;

  deduplicateMathElements(clone, doc);
  promoteNoscriptImages(clone, doc);
  stripNoiseElements(clone);
  normalizeAndCleanImages(clone, baseUri);
  const footnotes = extractFootnotes(clone, doc, clone);
  resolveAnchorUrls(clone, baseUri);

  return {
    html: clone.outerHTML,
    url,
    title: doc.title || 'Untitled article',
    isSelection: false,
    footnotes,
  };
}
