/**
 * Owns the open hover card and its timing. Listens on the reader's root (document
 * or the overlay's shadow root) instead of on the stage, so the stage only has to
 * render its markers:
 *  - hover over a footnote marker, a collapsed citation marker, a link, or visible
 *    citation text opens a card after `hoverCardDelayMs` (instantly when one is
 *    already showing); leaving marker and card closes it after a short grace;
 *  - keyboard focus on a marker opens it at once;
 *  - a click on a footnote or citation marker pins the card (also with cards off);
 *  - Esc (via ReaderApp), a click elsewhere, or scrolling the text closes it.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { IReaderEngine } from '../../shared/types';
import type { StageHandleRef } from '../stage-handle';
import { revealTokens } from '../search/reveal';
import { HoverCard, type HoverContent } from './HoverCard';
import {
  CARD_TRIGGER_SELECTOR,
  citationContent,
  citationRunAt,
  citationTextFor,
  contentForElement,
  targetToken,
} from './hover-content';
import { closeHoverCard, hoverCard } from './hover-state';

export interface HoverCardLayerProps {
  engine: IReaderEngine;
  stageRef: StageHandleRef;
}

const CLOSE_GRACE_MS = 180;
const CARD_SELECTOR = '.nova-hover-card';
const TEXT_SELECTOR = '.nova-prose-scroller';

function closestIn(target: EventTarget | null, selector: string): Element | null {
  const el = target as Element | null;
  return el && typeof el.closest === 'function' ? el.closest(selector) : null;
}

function pointInRects(range: Range, x: number, y: number): boolean {
  for (const r of Array.from(range.getClientRects())) {
    if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return true;
  }
  return false;
}

export function HoverCardLayer({ engine, stageRef }: HoverCardLayerProps) {
  const probeRef = useRef<HTMLSpanElement>(null);
  const card = hoverCard.value;
  const latest = useRef({ engine, stageRef });
  latest.current = { engine, stageRef };

  // Mode or document change: drop the card
  const mode = engine.mode.value;
  const doc = engine.doc.value;
  useEffect(() => {
    closeHoverCard();
  }, [mode, doc]);

  useEffect(() => {
    const root = probeRef.current?.getRootNode() as Document | ShadowRoot | undefined;
    if (!root) return;
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingId: string | null = null;
    let frame = 0;

    const settings = () => latest.current.engine.settings.value;
    const cancelOpen = () => {
      clearTimeout(openTimer);
      pendingId = null;
    };
    let closePending = false;
    const cancelClose = () => {
      clearTimeout(closeTimer);
      closePending = false;
    };

    const open = (
      id: string,
      build: () => { content: HoverContent; anchor: DOMRect | null } | null,
      via: 'hover' | 'focus',
      immediate = false,
    ) => {
      cancelClose();
      const cur = hoverCard.value;
      if (cur?.id === id || pendingId === id) return;
      cancelOpen();
      const show = () => {
        pendingId = null;
        const built = build();
        if (built) hoverCard.value = { id, ...built, via, pinned: false };
      };
      // Moving from one card's marker to another's: no second wait
      const delay = immediate || (cur && !cur.pinned) ? 0 : settings().hoverCardDelayMs;
      if (delay <= 0) show();
      else {
        pendingId = id;
        openTimer = setTimeout(show, delay);
      }
    };

    const scheduleClose = () => {
      cancelOpen();
      const cur = hoverCard.value;
      if (!cur || cur.pinned || closePending) return;
      closePending = true;
      closeTimer = setTimeout(() => {
        closePending = false;
        if (hoverCard.value && !hoverCard.value.pinned) hoverCard.value = null;
      }, CLOSE_GRACE_MS);
    };

    const elementCard = (el: Element) => {
      const d = latest.current.engine.doc.value;
      return d ? contentForElement(d, el) : null;
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (closestIn(e.target, CARD_SELECTOR)) {
        cancelClose();
        return;
      }
      if (!settings().hoverCards) return;
      const trigger = closestIn(e.target, CARD_TRIGGER_SELECTOR);
      if (!trigger || !trigger.closest(TEXT_SELECTOR)) return;
      const found = elementCard(trigger);
      if (!found) return;
      open(found.id, () => ({ content: found.content, anchor: trigger.getBoundingClientRect() }), 'hover');
    };

    const onPointerOut = (e: PointerEvent) => {
      const from = closestIn(e.target, CARD_TRIGGER_SELECTOR) ?? closestIn(e.target, CARD_SELECTOR);
      if (!from) return;
      const to = e.relatedTarget;
      if (closestIn(to, CARD_SELECTOR) || closestIn(to, CARD_TRIGGER_SELECTOR) === from) return;
      scheduleClose();
    };

    // Visible citation text has no element of its own: find it through the stage's token map
    const checkCitationAt = (x: number, y: number, target: EventTarget | null) => {
      frame = 0;
      const { engine: eng, stageRef: sref } = latest.current;
      const d = eng.doc.value;
      const stage = sref.current;
      if (!d || !stage || !settings().hoverCards) return;
      if (closestIn(target, CARD_SELECTOR) || closestIn(target, CARD_TRIGGER_SELECTOR)) return;
      const t = closestIn(target, TEXT_SELECTOR) ? stage.tokenAtPoint(x, y) : null;
      const run = t === null ? null : citationRunAt(d, t);
      const range = run && t !== null ? stage.rangeForTokens(t, t) : null;
      if (run && range && pointInRects(range, x, y)) {
        const text = citationTextFor(d, run[0], run[1]);
        open(`cite:${text}`, () => {
          const r = stage.rangeForTokens(run[0], run[1]);
          return { content: citationContent(d, text), anchor: r?.getClientRects()[0] ?? range.getBoundingClientRect() };
        }, 'hover');
        return;
      }
      // Over plain text: a pending card is dropped and a hover card starts to close
      if (pendingId) cancelOpen();
      const cur = hoverCard.value;
      if (cur && cur.via === 'hover' && !cur.pinned) scheduleClose();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || frame) return;
      const { clientX, clientY, target } = e;
      frame = requestAnimationFrame(() => checkCitationAt(clientX, clientY, target));
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!settings().hoverCards) return;
      const trigger = closestIn(e.target, CARD_TRIGGER_SELECTOR);
      if (!trigger || !trigger.closest(TEXT_SELECTOR)) return;
      const found = elementCard(trigger);
      if (found) open(found.id, () => ({ content: found.content, anchor: trigger.getBoundingClientRect() }), 'focus', true);
    };

    const onFocusOut = (e: FocusEvent) => {
      if (!closestIn(e.target, CARD_TRIGGER_SELECTOR)) return;
      if (closestIn(e.relatedTarget, CARD_SELECTOR)) return;
      const cur = hoverCard.value;
      if (cur?.via === 'focus' && !cur.pinned) hoverCard.value = null;
    };

    const onClick = (e: MouseEvent) => {
      if (closestIn(e.target, CARD_SELECTOR)) return;
      const trigger = closestIn(e.target, CARD_TRIGGER_SELECTOR);
      if (trigger && trigger.closest(TEXT_SELECTOR) && !trigger.matches('a[href]')) {
        const found = elementCard(trigger);
        if (found) {
          cancelOpen();
          cancelClose();
          hoverCard.value = { id: found.id, content: found.content, anchor: trigger.getBoundingClientRect(), via: 'hover', pinned: true };
          return;
        }
      }
      // A link (followed by the stage or the browser) or anything else: the card goes
      cancelOpen();
      closeHoverCard();
    };

    const onScroll = (e: Event) => {
      if (!hoverCard.value || closestIn(e.target, CARD_SELECTOR)) return;
      cancelOpen();
      closeHoverCard();
    };

    const onLeaveWindow = (e: PointerEvent) => {
      if (!e.relatedTarget) scheduleClose();
    };

    const opts = { capture: true } as const;
    root.addEventListener('pointerover', onPointerOver as EventListener);
    root.addEventListener('pointerout', onPointerOut as EventListener);
    root.addEventListener('pointermove', onPointerMove as EventListener, { passive: true });
    root.addEventListener('focusin', onFocusIn as EventListener);
    root.addEventListener('focusout', onFocusOut as EventListener);
    root.addEventListener('click', onClick as EventListener);
    root.addEventListener('scroll', onScroll, opts);
    root.addEventListener('pointerout', onLeaveWindow as EventListener);
    return () => {
      cancelOpen();
      cancelClose();
      if (frame) cancelAnimationFrame(frame);
      root.removeEventListener('pointerover', onPointerOver as EventListener);
      root.removeEventListener('pointerout', onPointerOut as EventListener);
      root.removeEventListener('pointermove', onPointerMove as EventListener);
      root.removeEventListener('focusin', onFocusIn as EventListener);
      root.removeEventListener('focusout', onFocusOut as EventListener);
      root.removeEventListener('click', onClick as EventListener);
      root.removeEventListener('scroll', onScroll, opts);
      root.removeEventListener('pointerout', onLeaveWindow as EventListener);
    };
  }, []);

  const goTo = (content: HoverContent) => {
    const d = engine.doc.value;
    const token = d ? targetToken(d, content) : null;
    closeHoverCard();
    if (token === null) return;
    revealTokens({ engine, stageRef, start: token, end: token, reason: 'link', how: 'view' });
  };

  return (
    <>
      <span ref={probeRef} class="nova-hover-probe" hidden />
      {card && (
        <HoverCard
          id={`nova-card-${card.id.replace(/[^\w-]/g, '_').slice(0, 40)}`}
          anchor={card.anchor}
          content={card.content}
          via={card.via}
          pinned={card.pinned}
          onClose={() => closeHoverCard()}
          onOpenTarget={goTo}
        />
      )}
    </>
  );
}
