import { signal } from '@preact/signals';
import type { IReaderEngine } from '../../shared/types';
import type { StageHandle } from '../stage-handle';
import type { HoverContent } from './HoverCard';
import {
  CARD_TRIGGER_SELECTOR,
  citationContent,
  citationRunAt,
  citationTextFor,
  contentForElement,
  nearestReference,
} from './hover-content';

/** Where markers and links count as card triggers (not the HUD, outline or cards) */
const TEXT_SELECTOR = '.nova-prose-scroller';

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

function pointInRange(range: Range, x: number, y: number): boolean {
  for (const r of Array.from(range.getClientRects())) {
    if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return true;
  }
  return false;
}

/**
 * Touch: a tap on a footnote / citation marker, a link with a preview, or visible
 * citation text opens its card, pinned (as a click on a marker does). Returns false
 * when there is no card for that spot. Links and citation text only with preview
 * cards on; markers always, as with a click.
 */
export function openCardAt(
  engine: IReaderEngine,
  stage: StageHandle | null,
  target: Element,
  x: number,
  y: number,
): boolean {
  const doc = engine.doc.value;
  if (!doc) return false;
  const cardsOn = engine.settings.value.hoverCards;
  const trigger = target.closest(CARD_TRIGGER_SELECTOR);
  if (trigger && trigger.closest(TEXT_SELECTOR) && (cardsOn || !trigger.matches('a[href]'))) {
    const found = contentForElement(doc, trigger);
    if (found) {
      hoverCard.value = {
        id: found.id,
        content: found.content,
        anchor: trigger.getBoundingClientRect(),
        via: 'hover',
        pinned: true,
      };
      return true;
    }
  }
  if (!cardsOn || !stage || !target.closest(TEXT_SELECTOR)) return false;
  const t = stage.tokenAtPoint(x, y);
  const run = t === null ? null : citationRunAt(doc, t);
  const range = run && t !== null ? stage.rangeForTokens(t, t) : null;
  if (!run || !range || !pointInRange(range, x, y)) return false;
  const text = citationTextFor(doc, run[0], run[1]);
  const full = stage.rangeForTokens(run[0], run[1]);
  hoverCard.value = {
    id: `cite:${text}`,
    content: citationContent(doc, text),
    anchor: full?.getClientRects()[0] ?? range.getBoundingClientRect(),
    via: 'hover',
    pinned: true,
  };
  return true;
}
