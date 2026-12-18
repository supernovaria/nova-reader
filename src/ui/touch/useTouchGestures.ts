/**
 * Touch input for the reader (phones, tablets, touch laptops). Pointer Events with
 * pointerType 'touch' only, so the mouse and pen behave exactly as before. Gestures
 * are recognised by `TouchGesture` (gesture.ts) and acted on through the reader's
 * action handlers (ReaderApp), never through key listeners.
 *
 * One tap does one thing: it closes an open card, or wakes the calm chrome, or opens
 * a card, or plays / pauses, or (Reader) lands on a word as a click does. When the tap
 * was handled here its click is swallowed, so the stage underneath never acts twice.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { ActionId } from '../../shared/actions';
import type { ReaderMode } from '../../shared/types';
import { DEFAULT_GESTURE_CONFIG, TouchGesture, inWakeEdge, isVisuallyFaded, touchZone, type GestureEvent } from './gesture';

export interface TouchGestureOptions {
  rootNode: Document | ShadowRoot;
  mode: ReaderMode;
  /** Read at the moment of the touch (the engine's signal, not a render's copy) */
  isPlaying(): boolean;
  /** Tap / hold / swipe in the paced modes (setting `touchGestures`) */
  gestures: boolean;
  /** Something modal (menu, palette, section card) owns input: leave touches alone */
  blocked: boolean;
  /** The chrome is faded (`data-nova-calm`) */
  calm: boolean;
  runAction(id: ActionId): boolean;
  /** Wake the faded chrome, or (wake: false) let it fade at once */
  setWake(wake: boolean): void;
  /** Keep a woken chrome awake a little longer (a touch on it) */
  touchedChrome(): void;
  cardOpen(): boolean;
  closeCard(): void;
  openCardAt(target: Element, x: number, y: number): boolean;
  /** Reader: is there a word under this point (a tap there is a click on the word) */
  wordAt(x: number, y: number): boolean;
  openMenuAt(target: Element, x: number, y: number): boolean;
}

/** A swallowed tap's click arrives within this time (or not at all) */
const CLICK_SWALLOW_MS = 800;

function eventTarget(e: Event): Element | null {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const t = (path[0] ?? e.target) as Node | null;
  if (!t) return null;
  return t instanceof Element ? t : t.parentElement;
}

export function useTouchGestures(options: TouchGestureOptions): void {
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    const root = optsRef.current.rootNode;
    const gesture = new TouchGesture(DEFAULT_GESTURE_CONFIG);
    let pointerId: number | null = null;
    let target: Element | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The hold paused playback (resume on release) */
    let froze = false;
    let swallowUntil = 0;
    /** A touch press on the stage is under way or just ended (native menus / selection stay off) */
    let stagePressUntil = 0;

    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const clearTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const swallowClick = () => {
      swallowUntil = now() + CLICK_SWALLOW_MS;
    };

    const tap = (x: number, y: number) => {
      const o = optsRef.current;
      const el = target;
      if (!el) return;
      if (o.cardOpen()) {
        o.closeCard();
        swallowClick();
        return;
      }
      if (o.openCardAt(el, x, y)) {
        swallowClick();
        return;
      }
      if (o.calm && inWakeEdge(y, window.innerHeight)) {
        o.setWake(true);
        swallowClick();
        return;
      }
      if (o.mode !== 'prose' && o.gestures) {
        o.runAction('playback.toggle');
        swallowClick();
        return;
      }
      // Reader (or gestures off): a word takes the click as usual, and so does a figure
      // (it opens the figure viewer); elsewhere the chrome toggles
      if (o.wordAt(x, y)) return;
      if (typeof el.closest === 'function' && el.closest('.nova-figure')) return;
      o.setWake(o.calm);
      swallowClick();
    };

    const handle = (events: GestureEvent[]) => {
      const o = optsRef.current;
      for (const ev of events) {
        switch (ev.type) {
          case 'tap':
            tap(ev.x, ev.y);
            break;
          case 'holdStart':
            // Pause in place: RSVP keeps the word on screen (v1's freeze)
            froze = o.isPlaying() && o.runAction('playback.toggleInPlace');
            swallowClick();
            break;
          case 'holdEnd':
            if (froze && !o.isPlaying()) o.runAction('playback.toggleInPlace');
            froze = false;
            break;
          case 'longPress':
            if (target && o.openMenuAt(target, ev.x, ev.y)) {
              window.getSelection?.()?.removeAllRanges();
            }
            swallowClick();
            break;
          case 'swipeStep': {
            const id: ActionId = ev.steps > 0 ? 'speed.faster' : 'speed.slower';
            for (let i = 0; i < Math.abs(ev.steps); i++) o.runAction(id);
            swallowClick();
            break;
          }
        }
      }
    };

    const schedule = () => {
      clearTimer();
      const due = gesture.nextDeadline();
      if (due === null) return;
      timer = setTimeout(() => {
        timer = null;
        handle(gesture.timeout(now()));
        schedule();
      }, Math.max(0, due - now()));
    };

    const finish = () => {
      clearTimer();
      pointerId = null;
      target = null;
      stagePressUntil = now() + CLICK_SWALLOW_MS;
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !e.isPrimary) return;
      swallowUntil = 0;
      if (gesture.active) handle(gesture.cancel());
      clearTimer();
      const o = optsRef.current;
      if (o.blocked) return;
      const el = eventTarget(e);
      const zone = touchZone(el);
      if (zone === 'chrome') {
        if (o.calm && isVisuallyFaded(el)) {
          // The faded chrome only wakes: the tap must not also press what was under it.
          // A calm shell whose bar is still shown (paused, focused) acts at once.
          e.stopPropagation();
          o.setWake(true);
          swallowClick();
        } else {
          o.touchedChrome();
        }
        return;
      }
      if (zone === 'control' || zone === 'card' || zone === 'other') {
        if (zone !== 'card' && o.cardOpen() && zone === 'control') o.closeCard();
        return;
      }
      const paced = o.mode !== 'prose' && o.gestures;
      const playing = o.isPlaying();
      pointerId = e.pointerId;
      target = el;
      stagePressUntil = Number.POSITIVE_INFINITY;
      gesture.down(e.clientX, e.clientY, now(), {
        hold: paced && playing,
        swipe: paced,
        longPress: !(paced && playing),
      });
      schedule();
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      handle(gesture.move(e.clientX, e.clientY, now()));
      schedule();
    };

    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      clearTimer();
      const events = gesture.up(e.clientX, e.clientY, now());
      handle(events);
      finish();
    };

    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      handle(gesture.cancel());
      finish();
    };

    const onClick = (e: Event) => {
      if (swallowUntil === 0) return;
      const live = now() <= swallowUntil;
      swallowUntil = 0;
      if (!live) return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Long-press on the stage: our menu instead of the browser's, and no word selection
    const pressing = () => gesture.active || now() <= stagePressUntil;
    const onContextMenu = (e: Event) => {
      const pe = e as PointerEvent;
      if (pe.pointerType !== 'touch' && !pressing()) return;
      if (touchZone(eventTarget(e)) !== 'stage') return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onSelectStart = (e: Event) => {
      if (!gesture.active) return;
      e.preventDefault();
    };

    const capture = { capture: true } as const;
    const passive = { capture: true, passive: true } as const;
    root.addEventListener('pointerdown', onDown as EventListener, capture);
    root.addEventListener('pointermove', onMove as EventListener, passive);
    root.addEventListener('pointerup', onUp as EventListener, capture);
    root.addEventListener('pointercancel', onCancel as EventListener, capture);
    root.addEventListener('click', onClick, capture);
    root.addEventListener('contextmenu', onContextMenu, capture);
    root.addEventListener('selectstart', onSelectStart, capture);
    return () => {
      clearTimer();
      root.removeEventListener('pointerdown', onDown as EventListener, capture);
      root.removeEventListener('pointermove', onMove as EventListener, passive);
      root.removeEventListener('pointerup', onUp as EventListener, capture);
      root.removeEventListener('pointercancel', onCancel as EventListener, capture);
      root.removeEventListener('click', onClick, capture);
      root.removeEventListener('contextmenu', onContextMenu, capture);
      root.removeEventListener('selectstart', onSelectStart, capture);
    };
  }, []);
}
