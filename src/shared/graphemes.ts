/**
 * Grapheme helpers with a fast path for common Latin, Greek, Cyrillic and punctuation text.
 *
 * `Intl.Segmenter` dominated `assembleDocument` (two thirds of its time). For the ranges below
 * every code unit is its own grapheme: every ordered pair of code units from the set segments as
 * two graphemes under `Intl.Segmenter` (checked exhaustively, 1,215² pairs, ICU 78), and no
 * grapheme rule that spans more than two code units (emoji ZWJ, regional indicators, Indic
 * conjuncts) involves these characters. The ranges stop right before combining marks
 * (U+0300–036F, U+0483–0489), and leave out C0/C1 controls (so CR LF), ZWJ / ZWNJ / bidi marks
 * (U+200B–200F, U+2028–202F) and U+205F onwards. A string with any code unit outside the set
 * goes to the segmenter as a whole.
 */

export interface GraphemeSegment {
  segment: string;
  index: number;
}

let segmenter: Intl.Segmenter | null | undefined;
let fastPathEnabled = true;

function getSegmenter(): Intl.Segmenter | null {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  }
  return segmenter;
}

/** True when every code unit of `text` is a grapheme of its own (see the ranges above). */
export function isSingleUnitText(text: string): boolean {
  if (!fastPathEnabled) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x7e) {
      if (c < 0x20) return false;
    } else if (c < 0x300) {
      if (c < 0xa0) return false;
    } else if (c < 0x530) {
      if (c < 0x370 || (c >= 0x483 && c <= 0x489)) return false;
    } else if (c < 0x2010 || c > 0x205e || (c >= 0x2028 && c <= 0x202f)) {
      return false;
    }
  }
  return true;
}

export function segmentGraphemes(text: string): GraphemeSegment[] {
  const result: GraphemeSegment[] = [];
  if (isSingleUnitText(text)) {
    for (let i = 0; i < text.length; i++) result.push({ segment: text[i], index: i });
    return result;
  }
  const seg = getSegmenter();
  if (seg) {
    for (const item of seg.segment(text)) result.push({ segment: item.segment, index: item.index });
  } else {
    // No Intl.Segmenter: code points (surrogate pairs stay whole)
    let index = 0;
    for (const ch of text) {
      result.push({ segment: ch, index });
      index += ch.length;
    }
  }
  return result;
}

export function countGraphemes(text: string): number {
  if (isSingleUnitText(text)) return text.length;
  const seg = getSegmenter();
  let count = 0;
  if (seg) {
    for (const _ of seg.segment(text)) count++;
  } else {
    for (const _ of text) count++;
  }
  return count;
}

/** Test hook: turn the fast path off to compare against the plain segmenter. */
export function setGraphemeFastPathForTests(enabled: boolean): void {
  fastPathEnabled = enabled;
}
