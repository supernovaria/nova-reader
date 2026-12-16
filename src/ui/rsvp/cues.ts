/**
 * RSVP cue geometry and pivot placement.
 *
 * Cues are drawn at CUE_SCALE of the word size and aligned by baseline in a flex row; the lift
 * that centres a cue glyph on the word's x-height (or puts a quote mark at quote height) comes
 * from canvas text metrics of the actual RSVP font, with fallbacks for environments without
 * canvas (jsdom) or before the font has loaded.
 */

/** Cue glyph size relative to the word. */
export const CUE_SCALE = 0.48;

export type CueKind = 'mid' | 'quote';

/** Lift in cue em (positive = up) for each glyph when metrics are unavailable. */
const FALLBACK_LIFT: Record<CueKind, number> = { mid: 0.24, quote: 0.72 };

let canvasCtx: CanvasRenderingContext2D | null | undefined;
/** A 2D context for text metrics; null where there is none (jsdom has no canvas). */
export function measureContext(): CanvasRenderingContext2D | null {
  if (canvasCtx !== undefined) return canvasCtx;
  try {
    const jsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
    canvasCtx =
      typeof document !== 'undefined' && !jsdom ? document.createElement('canvas').getContext('2d') : null;
  } catch {
    canvasCtx = null;
  }
  return canvasCtx;
}

/** Test hook: use a fake metrics context (or null for none). */
export function setMeasureContext(c: CanvasRenderingContext2D | null | undefined): void {
  canvasCtx = c;
  liftCache.clear();
}
const ctx = measureContext;

const liftCache = new Map<string, number>();

/** Whether `fontFamily` (a CSS font stack) is ready, so measurements are of the real face. */
function fontReady(fontFamily: string): boolean {
  try {
    return typeof document === 'undefined' || !document.fonts || document.fonts.check(`100px ${fontFamily}`);
  } catch {
    return true;
  }
}

/**
 * Vertical lift, in cue em, for `glyph` drawn at CUE_SCALE next to a word in `fontFamily`.
 * - 'mid': the glyph's ink centre sits on the middle of the word's x-height
 *   (brackets, `#`), so it reads as centred on lower-case text.
 * - 'quote': the glyph's top sits at the word's cap height, where a real quote mark sits.
 */
export function cueLift(glyph: string, kind: CueKind, fontFamily: string): number {
  const key = `${kind}|${glyph}|${fontFamily}`;
  const cached = liftCache.get(key);
  if (cached !== undefined) return cached;
  const c = ctx();
  if (!c || typeof c.measureText !== 'function') return FALLBACK_LIFT[kind];
  const base = 100;
  c.font = `${base}px ${fontFamily}`;
  const x = c.measureText('x');
  const cap = c.measureText('H');
  if (!x || typeof x.actualBoundingBoxAscent !== 'number' || !(x.actualBoundingBoxAscent > 0)) {
    return FALLBACK_LIFT[kind];
  }
  c.font = `${base * CUE_SCALE}px ${fontFamily}`;
  const g = c.measureText(glyph);
  const gTop = g.actualBoundingBoxAscent;
  const gBottom = -g.actualBoundingBoxDescent;
  let liftPx: number;
  if (kind === 'mid') {
    liftPx = x.actualBoundingBoxAscent / 2 - (gTop + gBottom) / 2;
  } else {
    liftPx = cap.actualBoundingBoxAscent - gTop;
  }
  const lift = liftPx / (base * CUE_SCALE);
  // Only cache measurements of the loaded face; fallback-font numbers would stick otherwise
  if (fontReady(fontFamily)) liftCache.set(key, lift);
  return lift;
}

/** Test hook: forget measured lifts. */
export function clearCueCache(): void {
  liftCache.clear();
}

const ALNUM = /[\p{L}\p{N}]/u;

/**
 * Move the pivot by `offset` letters/digits (−2..2), clamped to the word. Offsets are UTF-16
 * positions in `text`; the pivot grapheme keeps its own length (surrogate pairs and combining
 * marks stay whole as long as they follow a letter).
 */
export function shiftPivot(
  text: string,
  orpOffset: number,
  orpLength: number,
  offset: number,
): { orpOffset: number; orpLength: number } {
  if (!offset || !text) return { orpOffset, orpLength };
  // Start offsets of letter/digit graphemes
  const starts: number[] = [];
  const lengths: number[] = [];
  const seg =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => ({
          index: s.index,
          len: s.segment.length,
          ch: s.segment,
        }))
      : [...text].reduce<{ index: number; len: number; ch: string }[]>((acc, ch) => {
          const index = acc.length ? acc[acc.length - 1].index + acc[acc.length - 1].len : 0;
          acc.push({ index, len: ch.length, ch });
          return acc;
        }, []);
  for (const s of seg) {
    if (ALNUM.test(s.ch)) {
      starts.push(s.index);
      lengths.push(s.len);
    }
  }
  if (starts.length === 0) return { orpOffset, orpLength };
  let at = starts.findIndex((s) => s >= orpOffset);
  if (at < 0) at = starts.length - 1;
  const next = Math.max(0, Math.min(starts.length - 1, at + Math.round(offset)));
  return { orpOffset: starts[next], orpLength: lengths[next] };
}
