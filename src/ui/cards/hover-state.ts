import { signal } from '@preact/signals';
import type { IReaderEngine } from '../../shared/types';
import type { StageHandle } from '../stage-handle';
import type { HoverContent } from './HoverCard';
import { nearestReference } from './hover-content';

export interface OpenHoverCard {
  id: string;
  /** Marker rect in viewport coordinates; null centres the card */
  anchor: DOMRect | null;
  content: HoverContent;
  via: 'hover' | 'focus' | 'key';
  /** Opened by a click or the key: stays until Esc, a click elsewhere or a scroll */
  pinned: boolean;
}

/** Tokens searched either side of your place */
const NEAREST_REACH = 400;

export const hoverCard = signal<OpenHoverCard | null>(null);

export function closeHoverCard(): boolean {
  if (!hoverCard.value) return false;
  hoverCard.value = null;
  return true;
}

function visibleRect(stage: StageHandle | null, start: number, end: number): DOMRect | null {
  const range = stage?.rangeForTokens(start, end);
  const rect = range?.getClientRects()[0] ?? range?.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  if (typeof window !== 'undefined' && (rect.bottom < 0 || rect.top > window.innerHeight)) return null;
  return rect;
}

/**
 * The `hover.show` action: the card for the reference nearest your place (Reader:
 * whichever of your line and the scrolled-to position moved last; otherwise the
 * cursor). Pressed again, it closes the card.
 */
export function toggleNearestCard(engine: IReaderEngine, stage: StageHandle | null): boolean {
  if (closeHoverCard()) return true;
  const doc = engine.doc.value;
  if (!doc) return false;
  const found = nearestReference(doc, engine.displayIndex.value, NEAREST_REACH);
  if (!found) return false;
  hoverCard.value = {
    id: found.id,
    anchor: visibleRect(stage, found.start, found.end),
    content: found.content,
    via: 'key',
    pinned: true,
  };
  return true;
}
