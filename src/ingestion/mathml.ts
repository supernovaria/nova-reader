/**
 * MathML helpers for inline / display formulas.
 *
 * - `linearizeMathMl` gives a compact, readable text form (sᵢ, x², a∕b) used for
 *   RSVP, TTS, search and as the formula's key. It never contains whitespace, '-' or
 *   '/', so the tokenizer keeps a formula as one token.
 * - `sanitizeMathMl` serializes a MathML tree through an element / attribute
 *   allowlist (no scripts, links or event handlers) so the reader can render it.
 */

const SUB: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ',
  s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ', β: 'ᵦ', γ: 'ᵧ', ρ: 'ᵨ', φ: 'ᵩ', χ: 'ᵪ',
};

const SUP: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ',
  m: 'ᵐ', n: 'ⁿ', o: 'ᵒ', p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ',
  z: 'ᶻ', T: 'ᵀ', '′': '′', '*': '*', '∗': '*',
};

function mapScript(s: string, table: Record<string, string>, marker: '_' | '^'): string {
  const chars = Array.from(s);
  if (chars.length > 0 && chars.every((c) => table[c])) return chars.map((c) => table[c]).join('');
  return chars.length === 1 ? `${marker}${s}` : `${marker}(${s})`;
}

function wrap(s: string): string {
  return Array.from(s).length <= 1 || /^\(.*\)$/.test(s) ? s : `(${s})`;
}

function leafText(el: Element): string {
  return (el.textContent || '')
    .replace(/[\u2061\u2062\u2063\u2064\u200B]/g, '') // invisible apply-function / times / separator
    .replace(/-/g, '−')
    .replace(/\//g, '∕')
    .replace(/\s+/g, '');
}

export function linearizeMathMl(el: Element): string {
  const tag = el.localName.toLowerCase();
  const kids = Array.from(el.children);
  const lin = (i: number) => (kids[i] ? linearizeMathMl(kids[i]) : '');
  switch (tag) {
    case 'annotation':
    case 'annotation-xml':
    case 'mspace':
    case 'mprescripts':
    case 'none':
      return '';
    case 'semantics':
      return lin(0);
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext':
    case 'ms':
      return leafText(el);
    case 'msub':
      return lin(0) + mapScript(lin(1), SUB, '_');
    case 'msup':
      return lin(0) + mapScript(lin(1), SUP, '^');
    case 'msubsup':
      return lin(0) + mapScript(lin(1), SUB, '_') + mapScript(lin(2), SUP, '^');
    case 'munder':
      return lin(0) + mapScript(lin(1), SUB, '_');
    case 'mover': {
      const over = lin(1);
      // Accents (hat, bar, tilde, dot) read better as the base alone
      return /^[\^¯~˜˙¨→ˆ‾]$/.test(over) ? lin(0) : lin(0) + mapScript(over, SUP, '^');
    }
    case 'munderover':
      return lin(0) + mapScript(lin(1), SUB, '_') + mapScript(lin(2), SUP, '^');
    case 'mfrac':
      return `${wrap(lin(0))}∕${wrap(lin(1))}`;
    case 'msqrt':
      return `√${wrap(kids.map((k) => linearizeMathMl(k)).join(''))}`;
    case 'mroot':
      return `${mapScript(lin(1), SUP, '^')}√${wrap(lin(0))}`;
    default:
      return kids.length > 0 ? kids.map((k) => linearizeMathMl(k)).join('') : leafText(el);
  }
}

const ALLOWED_ELEMENTS = new Set([
  'math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msub', 'msup', 'msubsup',
  'mfrac', 'msqrt', 'mroot', 'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd', 'mlabeledtr',
  'mstyle', 'mpadded', 'mphantom', 'menclose', 'mmultiscripts', 'mprescripts', 'none', 'merror',
]);

const ALLOWED_ATTRS = new Set([
  'display', 'displaystyle', 'scriptlevel', 'mathvariant', 'stretchy', 'fence', 'separator', 'lspace',
  'rspace', 'accent', 'accentunder', 'linethickness', 'columnalign', 'rowalign', 'columnspacing',
  'rowspacing', 'columnlines', 'rowlines', 'frame', 'width', 'height', 'depth', 'voffset', 'notation',
  'form', 'largeop', 'movablelimits', 'symmetric', 'minsize', 'maxsize', 'columnspan', 'rowspan',
]);

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;');
}

function serialize(node: Node): string {
  if (node.nodeType === 3) return escapeText(node.nodeValue || '');
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = el.localName.toLowerCase();
  if (tag === 'annotation' || tag === 'annotation-xml') return '';
  const children = Array.from(el.childNodes).map(serialize).join('');
  if (!ALLOWED_ELEMENTS.has(tag)) return children; // drop the element, keep its content
  const attrs = Array.from(el.attributes)
    .filter((a) => ALLOWED_ATTRS.has(a.name.toLowerCase()) && !/[<>]/.test(a.value))
    .map((a) => ` ${a.name.toLowerCase()}="${escapeAttr(a.value)}"`)
    .join('');
  return `<${tag}${attrs}>${children}</${tag}>`;
}

/** Serialize a <math> element through the allowlist; '' if there is no usable MathML. */
export function sanitizeMathMl(el: Element): string {
  if (el.localName.toLowerCase() !== 'math') return '';
  const out = serialize(el);
  return out.startsWith('<math') ? out : '';
}

/** Key for a formula: its linear text with any whitespace removed. */
export function mathKey(linear: string): string {
  return linear.replace(/\s+/g, '');
}
