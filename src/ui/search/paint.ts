/**
 * Paints search matches with the CSS Custom Highlight API (nova-search-hit for all,
 * nova-search-active for the current one). Ranges come from the stage handle, so
 * they follow the stage's own token map; repaint after the stage rebuilds its text.
 */
import type { SearchHit } from '../../search/search-index';
import type { StageHandle } from '../stage-handle';

const HIT = 'nova-search-hit';
const ACTIVE = 'nova-search-active';
/** Ranges painted at most (a one-letter query can match thousands of places) */
const MAX_RANGES = 1500;

type HighlightCtor = new (...ranges: Range[]) => { priority: number };

function registry(): Map<string, unknown> | null {
  if (typeof CSS === 'undefined') return null;
  return (CSS as unknown as { highlights?: Map<string, unknown> }).highlights ?? null;
}

function highlightCtor(): HighlightCtor | null {
  return (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight ?? null;
}

export function clearSearchPaint(): void {
  const reg = registry();
  reg?.delete(HIT);
  reg?.delete(ACTIVE);
}

function rangesForHit(stage: StageHandle, hit: SearchHit, query: string): Range[] {
  if (hit.kind === 'caption' || hit.kind === 'table' || hit.kind === 'code') {
    const inBlock = stage.rangesInBlock(hit.blockId, query.trim());
    if (inBlock.length) return inBlock;
  }
  const r = stage.rangeForTokens(hit.startToken, hit.endToken);
  return r ? [r] : [];
}

export function paintSearch(stage: StageHandle | null, hits: SearchHit[], active: number, query: string): void {
  const reg = registry();
  const Ctor = highlightCtor();
  if (!reg || !Ctor) return;
  if (!stage || hits.length === 0) {
    clearSearchPaint();
    return;
  }
  const all: Range[] = [];
  for (const hit of hits) {
    if (hit.hidden) continue;
    for (const r of rangesForHit(stage, hit, query)) {
      if (all.length < MAX_RANGES) all.push(r);
    }
  }
  const hl = new Ctor(...all);
  hl.priority = 1;
  reg.set(HIT, hl);

  const cur = hits[active];
  const activeRanges = cur ? rangesForHit(stage, cur, query) : [];
  if (activeRanges.length) {
    const ah = new Ctor(...activeRanges);
    ah.priority = 2;
    reg.set(ACTIVE, ah);
  } else {
    reg.delete(ACTIVE);
  }
}
