/**
 * RSVP heading badge: heading levels relative to the document. The shallowest level
 * present becomes `#`, the next distinct level `##`, and so on, so a page whose
 * headings are h4 and h5 shows `#` and `##` rather than `####` and `#####`. Past
 * MAX_HEADING_MARKS the depth is written as a number (`#4`, `#5`) to save width.
 */
export const MAX_HEADING_MARKS = 3;

/** Distinct heading levels present -> 1-based depth (shallowest = 1) */
export function headingDepths(levels: Iterable<number>): Map<number, number> {
  const distinct = Array.from(new Set(levels)).filter((l) => Number.isFinite(l)).sort((a, b) => a - b);
  return new Map(distinct.map((level, i) => [level, i + 1]));
}

/** The badge text for a heading of `level`; levels not in `depths` fall back to the raw level */
export function headingMark(level: number, depths: Map<number, number>): string {
  const depth = Math.max(1, depths.get(level) ?? level);
  return depth <= MAX_HEADING_MARKS ? '#'.repeat(depth) : `#${depth}`;
}
