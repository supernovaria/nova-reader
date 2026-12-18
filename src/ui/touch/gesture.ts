/**
 * Touch gesture recognition for one finger, without the DOM: the hook in
 * useTouchGestures.ts feeds it pointer positions and times and acts on what it reports.
 *
 *  - tap: released before any other gesture started. A tap on a side third of the RSVP
 *    word area (`side`, paused) steps a word back / forward instead (`wordStep`);
 *  - side hold (`side` set): still for `repeatDelayMs` keeps stepping words, gently
 *    accelerating (`repeatIntervalMs`), until release;
 *  - hold (`hold` option, paced modes while playing): still for `holdMs`, reported as
 *    holdStart, then holdEnd on release (the v1 "freeze", now a peek);
 *  - long-press (`longPress` option): still for `longPressMs` (opens the context menu);
 *  - speed drag (`speedDrag`, the RSVP word area): vertical travel past the slop is a
 *    ratchet, one speed step per `speedStepPx` from where the finger went down (up =
 *    faster), also while held;
 *  - scrub (`scrub`, paced and paused): sideways travel past the slop moves through the
 *    words, one per `scrubStepPx` (drag the text left = forward);
 *  - anything else that moves past the slop is a scroll and reports nothing.
 */

export interface GestureConfig {
  /** Travel (px) before a press counts as moving */
  slopPx: number;
  holdMs: number;
  longPressMs: number;
  /** Vertical travel (px) per speed step */
  speedStepPx: number;
  /** Sideways travel (px) per word when scrubbing */
  scrubStepPx: number;
  /** A side press held this long starts stepping words */
  repeatDelayMs: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  slopPx: 10,
  holdMs: 200,
  longPressMs: 450,
  speedStepPx: 30,
  scrubStepPx: 40,
  repeatDelayMs: 400,
};

/** Side hold: first interval, how much each next one shrinks, and the floor (gentle) */
export const REPEAT_FIRST_MS = 280;
export const REPEAT_FACTOR = 0.85;
export const REPEAT_MIN_MS = 90;

/** Time before the n-th repeat after the first step of a side hold (n from 1) */
export function repeatIntervalMs(n: number): number {
  return Math.max(REPEAT_MIN_MS, Math.round(REPEAT_FIRST_MS * REPEAT_FACTOR ** Math.max(0, n - 1)));
}

/** Ratchet: whole steps for a signed travel (truncated toward zero, so a notch needs full travel) */
export function ratchetSteps(travelPx: number, stepPx: number): number {
  if (!(stepPx > 0)) return 0;
  return Math.trunc(travelPx / stepPx) || 0;
}

/** Which third of a box a point is in: -1 left, 0 centre, 1 right (0 for an empty box) */
export function sideOf(x: number, left: number, width: number): -1 | 0 | 1 {
  if (!(width > 0)) return 0;
  const f = (x - left) / width;
  return f < 1 / 3 ? -1 : f > 2 / 3 ? 1 : 0;
}

export interface GestureOptions {
  hold: boolean;
  longPress: boolean;
  /** Vertical drag changes speed (RSVP word area, `touchSpeedControl` 'drag') */
  speedDrag: boolean;
  /** Sideways drag moves through the words (paced, paused) */
  scrub: boolean;
  /** Paused RSVP: the press is on a side third (tap = a word step, hold = keep stepping) */
  side: -1 | 0 | 1;
}

export type GestureEvent =
  | { type: 'tap'; x: number; y: number }
  | { type: 'holdStart' }
  | { type: 'holdEnd' }
  | { type: 'longPress'; x: number; y: number }
  /** A speed drag began (before its first step) */
  | { type: 'speedStart' }
  /** Signed number of new speed steps since the last report (up = faster) */
  | { type: 'speedStep'; steps: number }
  /** The speed drag ended; `steps` is its net change */
  | { type: 'speedEnd'; steps: number }
  /** Signed number of words to move: a side tap / hold or a scrub */
  | { type: 'wordStep'; steps: number; via: 'side' | 'scrub' }
  /** A side hold or a scrub ended; `steps` is its net change */
  | { type: 'wordNavEnd'; steps: number; via: 'side' | 'scrub' };

type Phase = 'idle' | 'pressed' | 'held' | 'longPressed' | 'repeating' | 'speeding' | 'scrubbing' | 'scrolling';

const NO_OPTIONS: GestureOptions = { hold: false, longPress: false, speedDrag: false, scrub: false, side: 0 };

export class TouchGesture {
  private phase: Phase = 'idle';
  private opts: GestureOptions = NO_OPTIONS;
  private x0 = 0;
  private y0 = 0;
  private t0 = 0;
  /** Held when the speed drag started: release ends the hold too */
  private heldDuringDrag = false;
  private stepsReported = 0;
  /** Side hold: steps so far and when the next one is due */
  private repeats = 0;
  private nextRepeatAt = 0;

  constructor(private readonly cfg: GestureConfig = DEFAULT_GESTURE_CONFIG) {}

  get active(): boolean {
    return this.phase !== 'idle';
  }

  /** Still pressed with no gesture decided yet (a tap, hold or long-press may follow) */
  get pending(): boolean {
    return this.phase === 'pressed';
  }

  /** The press turned into something other than a tap (hold, long-press, drag, scroll) */
  get consumed(): boolean {
    return this.phase !== 'idle' && this.phase !== 'pressed';
  }

  down(x: number, y: number, t: number, opts: Partial<GestureOptions>): void {
    this.phase = 'pressed';
    this.opts = { ...NO_OPTIONS, ...opts };
    this.x0 = x;
    this.y0 = y;
    this.t0 = t;
    this.heldDuringDrag = false;
    this.stepsReported = 0;
    this.repeats = 0;
    this.nextRepeatAt = 0;
  }

  /** When `timeout` should next be called, or null */
  nextDeadline(): number | null {
    if (this.phase === 'repeating') return this.nextRepeatAt;
    if (this.phase !== 'pressed') return null;
    if (this.opts.hold) return this.t0 + this.cfg.holdMs;
    if (this.opts.side !== 0) return this.t0 + this.cfg.repeatDelayMs;
    if (this.opts.longPress) return this.t0 + this.cfg.longPressMs;
    return null;
  }

  timeout(t: number): GestureEvent[] {
    if (this.phase === 'repeating') {
      let n = 0;
      while (t >= this.nextRepeatAt) {
        n++;
        this.repeats++;
        this.nextRepeatAt += repeatIntervalMs(this.repeats);
      }
      return n ? [{ type: 'wordStep', steps: n * this.opts.side, via: 'side' }] : [];
    }
    if (this.phase !== 'pressed') return [];
    if (this.opts.hold) {
      if (t < this.t0 + this.cfg.holdMs) return [];
      this.phase = 'held';
      return [{ type: 'holdStart' }];
    }
    if (this.opts.side !== 0) {
      const at = this.t0 + this.cfg.repeatDelayMs;
      if (t < at) return [];
      this.phase = 'repeating';
      this.repeats = 0;
      this.nextRepeatAt = at;
      // The first step is due now; later ones follow if the timer was late
      return this.timeout(t);
    }
    if (this.opts.longPress && t >= this.t0 + this.cfg.longPressMs) {
      this.phase = 'longPressed';
      return [{ type: 'longPress', x: this.x0, y: this.y0 }];
    }
    return [];
  }

  move(x: number, y: number, t: number): GestureEvent[] {
    if (this.phase === 'idle') return [];
    // A timer that should have fired already (busy main thread) wins over the move
    const late = this.phase === 'pressed' ? this.timeout(t) : [];
    if (late.length) return [...late, ...this.move(x, y, t)];

    const dx = x - this.x0;
    const dy = y - this.y0;
    const out: GestureEvent[] = [];
    if (this.phase === 'pressed' || this.phase === 'held') {
      if (Math.hypot(dx, dy) <= this.cfg.slopPx) return [];
      const sideways = Math.abs(dx) > Math.abs(dy);
      if (!sideways && this.opts.speedDrag) {
        this.heldDuringDrag = this.phase === 'held';
        this.phase = 'speeding';
        this.stepsReported = 0;
        out.push({ type: 'speedStart' });
      } else if (sideways && this.opts.scrub && this.phase === 'pressed') {
        this.phase = 'scrubbing';
        this.stepsReported = 0;
      } else if (this.phase === 'pressed') {
        this.phase = 'scrolling';
        return [];
      } else {
        // Held, then dragged another way: stays a hold until released
        return [];
      }
    }
    if (this.phase === 'speeding') {
      const steps = ratchetSteps(-dy, this.cfg.speedStepPx);
      const delta = steps - this.stepsReported;
      if (delta !== 0) {
        this.stepsReported = steps;
        out.push({ type: 'speedStep', steps: delta });
      }
    } else if (this.phase === 'scrubbing') {
      const steps = ratchetSteps(-dx, this.cfg.scrubStepPx);
      const delta = steps - this.stepsReported;
      if (delta !== 0) {
        this.stepsReported = steps;
        out.push({ type: 'wordStep', steps: delta, via: 'scrub' });
      }
    }
    return out;
  }

  up(x: number, y: number, t: number): GestureEvent[] {
    // A side hold whose timer has not run yet still counts as a hold
    const late = this.phase === 'pressed' && this.opts.side !== 0 ? this.timeout(t) : [];
    const out: GestureEvent[] = [...late];
    switch (this.phase) {
      case 'pressed':
        if (this.opts.side !== 0) {
          out.push({ type: 'wordStep', steps: this.opts.side, via: 'side' });
          out.push({ type: 'wordNavEnd', steps: this.opts.side, via: 'side' });
        } else {
          out.push({ type: 'tap', x, y });
        }
        break;
      case 'repeating':
        out.push({ type: 'wordNavEnd', steps: this.repeats * this.opts.side, via: 'side' });
        break;
      default:
        out.push(...this.finishDrag());
        break;
    }
    this.phase = 'idle';
    return out;
  }

  /** The browser took the touch over (scrolling, zoom) or it was interrupted */
  cancel(): GestureEvent[] {
    const out: GestureEvent[] =
      this.phase === 'repeating'
        ? [{ type: 'wordNavEnd', steps: this.repeats * this.opts.side, via: 'side' }]
        : this.finishDrag();
    this.phase = 'idle';
    return out;
  }

  private finishDrag(): GestureEvent[] {
    switch (this.phase) {
      case 'held':
        return [{ type: 'holdEnd' }];
      case 'speeding': {
        const out: GestureEvent[] = [{ type: 'speedEnd', steps: this.stepsReported }];
        if (this.heldDuringDrag) out.push({ type: 'holdEnd' });
        return out;
      }
      case 'scrubbing':
        return [{ type: 'wordNavEnd', steps: this.stepsReported, via: 'scrub' }];
      default:
        return [];
    }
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
