import type { ViewAnchor } from '../shared/types';

/**
 * What a text stage (ProseStage) offers to the rest of the reader: the key
 * dispatcher, search and view-only jumps. Only the full-size stage registers one;
 * the Split strip and the RSVP stage leave the ref null.
 */
export interface StageHandle {
  /** Token at the reading line (30 % of the view) and its distance from the view's top */
  viewAnchor(): ViewAnchor | null;
  /** DOM range covering tokens start..end (inclusive), or null when not rendered */
  rangeForTokens(start: number, end: number): Range | null;
  /** Occurrences of `needle` inside one block's element (captions, tables, code) */
  rangesInBlock(blockId: number, needle: string): Range[];
  tokenAtPoint(x: number, y: number): number | null;
  /** Reader: move the focus line by one line or one paragraph */
  moveLine(dir: 1 | -1, byParagraph: boolean): void;
  /** Reader: bring the focus line back into view */
  jumpToLine(): void;
  /** Start (1 down, -1 up) or stop (0) the held-key glide */
  glide(dir: -1 | 0 | 1): void;
  /** Smooth scroll by a fraction of the view height (0.5 = half a page down) */
  scrollByViewport(fraction: number): void;
  scrollToEdge(edge: 'top' | 'bottom'): void;
}

export type StageHandleRef = { current: StageHandle | null };
