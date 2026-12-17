/**
 * Touch gesture recognition for one finger, without the DOM: the hook in
 * useTouchGestures.ts feeds it pointer positions and times and acts on what it reports.
 *
 *  - tap: released before any other gesture started;
 *  - hold (`hold` option, paced modes while playing): still for `holdMs`, reported as
 *    holdStart, then holdEnd on release (the v1 "freeze");
 *  - long-press (`longPress` option): still for `longPressMs` (opens the context menu);
 *  - swipe (`swipe` option): sideways travel past the slop; every `swipeStepPx` reports
 *    one speed step (right = faster), also while held (v1: hold + swipe);
 *  - anything else that moves past the slop is a scroll and reports nothing.
 */

export interface GestureConfig {
  /** Travel (px) before a press counts as moving */
  slopPx: number;
  holdMs: number;
  longPressMs: number;
  /** Sideways travel (px) per speed step */
  swipeStepPx: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  slopPx: 10,
  holdMs: 200,
  longPressMs: 450,
  swipeStepPx: 40,
};

export interface GestureOptions {
  hold: boolean;
  longPress: boolean;
  swipe: boolean;
}

export type GestureEvent =
  | { type: 'tap'; x: number; y: number }
  | { type: 'holdStart' }
  | { type: 'holdEnd' }
  | { type: 'longPress'; x: number; y: number }
  /** Signed number of new speed steps since the last report */
  | { type: 'swipeStep'; steps: number };

type Phase = 'idle' | 'pressed' | 'held' | 'longPressed' | 'swiping' | 'scrolling';

export class TouchGesture {
  private phase: Phase = 'idle';
  private opts: GestureOptions = { hold: false, longPress: false, swipe: false };
  private x0 = 0;
  private y0 = 0;
  private t0 = 0;
  /** Held when the swipe started: release ends the hold too */
  private heldDuringSwipe = false;
  private stepsReported = 0;

  constructor(private readonly cfg: GestureConfig = DEFAULT_GESTURE_CONFIG) {}

  get active(): boolean {
    return this.phase !== 'idle';
  }

  /** Still pressed with no gesture decided yet (a tap, hold or long-press may follow) */
  get pending(): boolean {
    return this.phase === 'pressed';
  }

  /** The press turned into something other than a tap (hold, long-press, swipe, scroll) */
  get consumed(): boolean {
    return this.phase !== 'idle' && this.phase !== 'pressed';
  }

  down(x: number, y: number, t: number, opts: GestureOptions): void {
    this.phase = 'pressed';
    this.opts = opts;
    this.x0 = x;
    this.y0 = y;
    this.t0 = t;
    this.heldDuringSwipe = false;
    this.stepsReported = 0;
  }

  /** When `timeout` should next be called, or null */
  nextDeadline(): number | null {
    if (this.phase !== 'pressed') return null;
    if (this.opts.hold) return this.t0 + this.cfg.holdMs;
    if (this.opts.longPress) return this.t0 + this.cfg.longPressMs;
    return null;
  }

  timeout(t: number): GestureEvent[] {
    if (this.phase !== 'pressed') return [];
    if (this.opts.hold && t >= this.t0 + this.cfg.holdMs) {
      this.phase = 'held';
      return [{ type: 'holdStart' }];
    }
    if (!this.opts.hold && this.opts.longPress && t >= this.t0 + this.cfg.longPressMs) {
      this.phase = 'longPressed';
      return [{ type: 'longPress', x: this.x0, y: this.y0 }];
    }
    return [];
  }

  move(x: number, y: number, t: number): GestureEvent[] {
    if (this.phase === 'idle') return [];
    // A timer that should have fired already (busy main thread) wins over the move
    const late = this.timeout(t);
    if (late.length) return [...late, ...this.move(x, y, t)];

    const dx = x - this.x0;
    const dy = y - this.y0;
    if (this.phase === 'pressed' || this.phase === 'held') {
      if (Math.hypot(dx, dy) <= this.cfg.slopPx) return [];
      if (this.opts.swipe && Math.abs(dx) > Math.abs(dy)) {
        this.heldDuringSwipe = this.phase === 'held';
        this.phase = 'swiping';
      } else if (this.phase === 'pressed') {
        this.phase = 'scrolling';
        return [];
      } else {
        // Held, then dragged up or down: stays a hold until released
        return [];
      }
    }
    if (this.phase !== 'swiping') return [];
    const steps = Math.trunc(dx / this.cfg.swipeStepPx);
    const delta = steps - this.stepsReported;
    if (delta === 0) return [];
    this.stepsReported = steps;
    return [{ type: 'swipeStep', steps: delta }];
  }

  up(x: number, y: number, t: number): GestureEvent[] {
    void t;
    const out: GestureEvent[] = [];
    switch (this.phase) {
      case 'pressed':
        out.push({ type: 'tap', x, y });
        break;
      case 'held':
        out.push({ type: 'holdEnd' });
        break;
      case 'swiping':
        if (this.heldDuringSwipe) out.push({ type: 'holdEnd' });
        break;
      default:
        break;
    }
    this.phase = 'idle';
    return out;
  }

  /** The browser took the touch over (scrolling, zoom) or it was interrupted */
  cancel(): GestureEvent[] {
    const held = this.phase === 'held' || (this.phase === 'swiping' && this.heldDuringSwipe);
    this.phase = 'idle';
    return held ? [{ type: 'holdEnd' }] : [];
  }
}

export type TouchZone =
  /** A preview card: native behaviour (its links and buttons work) */
  | 'card'
  /** HUD, bottom bar, outline rail */
  | 'chrome'
  /** A button or field inside the stage: native behaviour */
  | 'control'
  /** The reading stage (text, RSVP word, margins) */
  | 'stage'
  /** Anything else (menus, sheets, dialogs): left alone */
  | 'other';

const CARD_SELECTOR = '.nova-hover-card';
const CHROME_SELECTOR = '.nova-top-hud, .nova-control-bar, .nova-outline-rail';
const STAGE_SELECTOR = '.nova-prose-stage, .nova-rsvp-stage, .nova-split-stage';
const CONTROL_SELECTOR =
  'button, input, select, textarea, label, summary, [role="button"], [role="separator"], [contenteditable="true"]';

export function touchZone(target: Element | null): TouchZone {
  if (!target || typeof target.closest !== 'function') return 'other';
  if (target.closest(CARD_SELECTOR)) return 'card';
  if (target.closest(CHROME_SELECTOR)) return 'chrome';
  if (!target.closest(STAGE_SELECTOR)) return 'other';
  if (target.closest(CONTROL_SELECTOR)) return 'control';
  return 'stage';
}

/** Bands along the top and bottom of the view where a tap wakes the chrome (as the mouse) */
export const WAKE_EDGE_TOP = 84;
export const WAKE_EDGE_BOTTOM = 96;

export function inWakeEdge(y: number, viewportHeight: number): boolean {
  return y < WAKE_EDGE_TOP || y > viewportHeight - WAKE_EDGE_BOTTOM;
}

/** Below this effective opacity a control counts as faded (calm bar 0.08, outline rail 0.35) */
export const FADED_OPACITY = 0.6;

/**
 * Is this element drawn faded: the product of its own and its ancestors' computed
 * opacity. The calm flag alone is not enough: a focused or hovered bar stays fully
 * visible while the shell is calm, and a tap on what you can see should act.
 */
export function isVisuallyFaded(el: Element | null, threshold = FADED_OPACITY): boolean {
  const view = el?.ownerDocument?.defaultView;
  if (!el || !view || typeof view.getComputedStyle !== 'function') return false;
  let opacity = 1;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const value = Number.parseFloat(view.getComputedStyle(node).opacity);
    if (Number.isFinite(value)) opacity *= value;
    if (opacity < threshold) return true;
  }
  return false;
}
