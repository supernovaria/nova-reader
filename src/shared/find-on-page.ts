/**
 * "Show on original page": locate a passage from the reader inside the live page
 * and reveal it the way Ctrl+F would (scroll + selection + brief flash).
 *
 * Matching ignores whitespace, case, and quote/dash variants, then falls back to
 * the longest clause and to the first / last few words, because extraction can
 * differ from the page's rendered text in small ways.
 */

const REVEAL_HIGHLIGHT = 'nova-reveal';
const REVEAL_STYLE_ID = 'nova-reveal-style';

function normChar(ch: string): string {
  if (/[‘’‚‛′`]/.test(ch)) return "'";
  if (/[“”„″]/.test(ch)) return '"';
  if (/[‐-―−]/.test(ch)) return '-';
  return ch.toLowerCase();
}

function normalizeCompact(text: string): string {
  let out = '';
  for (const ch of text) {
    if (/\s/.test(ch) || ch === '­' || ch === '​') continue;
    out += normChar(ch);
  }
  return out;
}

function candidateSnippets(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const out: string[] = [clean];
  const clauses = clean
    .split(/[,;:()[\]]/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 24)
    .sort((a, b) => b.length - a.length);
  out.push(...clauses.slice(0, 3));
  const words = clean.split(' ');
  if (words.length > 8) {
    out.push(words.slice(0, 8).join(' '));
    out.push(words.slice(-8).join(' '));
  }
  return out;
}

export function revealTextInPage(text: string, excludeHostId?: string): boolean {
  if (!document.body || !text.trim()) return false;

  // Flatten visible text, whitespace removed, keeping a char -> (node, offset) map
  let flat = '';
  const mapNode: Text[] = [];
  const mapOffset: number[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const p = node.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest('script, style, noscript, template, textarea')) return NodeFilter.FILTER_REJECT;
      if (excludeHostId && p.closest(`#${excludeHostId}`)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const data = n.data;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (/\s/.test(ch) || ch === '­' || ch === '​') continue;
      const nc = normChar(ch);
      for (let k = 0; k < nc.length; k++) {
        flat += nc[k];
        mapNode.push(n);
        mapOffset.push(i);
      }
    }
  }

  for (const snippet of candidateSnippets(text)) {
    const needle = normalizeCompact(snippet);
    if (needle.length < 12) continue;
    const idx = flat.indexOf(needle);
    if (idx < 0) continue;

    const endIdx = idx + needle.length - 1;
    const range = document.createRange();
    try {
      range.setStart(mapNode[idx], mapOffset[idx]);
      range.setEnd(mapNode[endIdx], mapOffset[endIdx] + 1);
    } catch {
      continue;
    }

    const anchorEl = range.startContainer.parentElement;
    anchorEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });

    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    flashRange(range);
    return true;
  }
  return false;
}

function flashRange(range: Range): void {
  if (typeof CSS === 'undefined') return;
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!registry || !HighlightCtor) return;
  if (!document.getElementById(REVEAL_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = REVEAL_STYLE_ID;
    style.textContent = `::highlight(${REVEAL_HIGHLIGHT}) { background-color: rgba(255, 205, 60, 0.6); color: inherit; }`;
    (document.head || document.documentElement).appendChild(style);
  }
  registry.set(REVEAL_HIGHLIGHT, new HighlightCtor(range));
  setTimeout(() => registry.delete(REVEAL_HIGHLIGHT), 6000);
}

/** Chrome's native "scroll to text" link, used when the original tab isn't open. */
export function buildTextFragmentUrl(url: string, text: string): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/-/g, '%2D');
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const base = url.split('#')[0];
  const frag =
    words.length <= 10
      ? enc(words.join(' '))
      : `${enc(words.slice(0, 5).join(' '))},${enc(words.slice(-5).join(' '))}`;
  return `${base}#:~:text=${frag}`;
}

export function sameDocumentUrl(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    ua.hash = '';
    ub.hash = '';
    return ua.href === ub.href;
  } catch {
    return a.split('#')[0] === b.split('#')[0];
  }
}
