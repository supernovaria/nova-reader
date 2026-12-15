/**
 * Locating and building rendered formulas for tokens flagged TokenFlag.Math.
 * MathML strings come from doc.math and were sanitized at ingestion (allowlist).
 */

const LEADING_PUNCT = /^[([{“"'‘]+$/;
const TRAILING_PUNCT = /^[.,;:!?)\]}”"'’]+$/;

export interface MathTokenParts {
  prefix: string;
  key: string;
  suffix: string;
  mathMl: string;
}

/** Split a math token's raw text into (punctuation, formula, punctuation). */
export function splitMathToken(
  raw: string,
  table: Record<string, string> | undefined,
): MathTokenParts | null {
  if (!table) return null;
  if (table[raw]) return { prefix: '', key: raw, suffix: '', mathMl: table[raw] };
  for (let p = 0; p <= 3 && p < raw.length; p++) {
    for (let s = 0; s <= 3 && p + s < raw.length; s++) {
      const key = raw.slice(p, raw.length - s);
      const prefix = raw.slice(0, p);
      const suffix = raw.slice(raw.length - s);
      if (!table[key]) continue;
      if ((prefix && !LEADING_PUNCT.test(prefix)) || (suffix && !TRAILING_PUNCT.test(suffix))) continue;
      return { prefix, key, suffix, mathMl: table[key] };
    }
  }
  return null;
}

const parsedCache = new Map<string, Element | null>();

/** A fresh <math> element for a sanitized MathML string (parsed once, then cloned). */
export function buildMathElement(mathMl: string): Element | null {
  let proto = parsedCache.get(mathMl);
  if (proto === undefined) {
    const tpl = document.createElement('template');
    tpl.innerHTML = mathMl;
    proto = tpl.content.firstElementChild;
    parsedCache.set(mathMl, proto ?? null);
  }
  return proto ? (proto.cloneNode(true) as Element) : null;
}
