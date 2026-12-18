/**
 * Touch feedback drawn by the RSVP stage. Everything sits above the word (the speed
 * readout, the side-step chevron) or at the foot of the stage (hints, the - / + speed
 * buttons), never on the word itself.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { IReaderEngine } from '../../shared/types';
import { HINT_TEXT, hintActive, loadHints, type HintId } from '../feedback/hints';
import { beginSpeedStroke, endSpeedStroke, speedStroke, strokeDeltaLabel, wordNavFlash } from '../touch/touch-feedback';

/** The readout stays this long after the stroke ends, then fades */
export const READOUT_LINGER_MS = 1100;
/** The side-step chevron shows this long */
const CHEVRON_MS = 420;
/** A touch hint stays up this long after the state it explains begins */
export const TOUCH_HINT_MS = 5000;

/** A coarse primary pointer: phones and tablets (touch laptops keep their mouse UI) */
export function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
}

/** Large WPM and the change this stroke, above the word while a speed stroke runs */
export function SpeedReadout({ engine }: { engine: IReaderEngine }) {
  const stroke = speedStroke.value;
  const wpm = engine.effectiveWpm.value;
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (stroke.seq === 0) return;
    if (stroke.active) {
      setOn(true);
      return;
    }
    const t = setTimeout(() => setOn(false), READOUT_LINGER_MS);
    return () => clearTimeout(t);
  }, [stroke.seq, stroke.active]);
  const delta = stroke.seq ? wpm - stroke.startWpm : 0;
  return (
    <div class={`nova-rsvp-readout${on ? ' is-on' : ''}`} aria-hidden="true">
      <div class="nova-rsvp-readout-wpm">
        <b>{wpm}</b>
        <small>wpm</small>
      </div>
      <em>{strokeDeltaLabel(delta)} this stroke</em>
    </div>
  );
}

/** ‹ or › over the side third that was tapped, at the readout's height */
export function WordNavChevron() {
  const flash = wordNavFlash.value;
  const [shown, setShown] = useState<{ seq: number; dir: -1 | 1 } | null>(null);
  const firstSeq = useRef(flash?.seq ?? 0);
  useEffect(() => {
    if (!flash || flash.seq === firstSeq.current) return;
    setShown({ seq: flash.seq, dir: flash.dir });
    const t = setTimeout(() => setShown(null), CHEVRON_MS);
    return () => clearTimeout(t);
  }, [flash?.seq]);
  return (
    <>
      <span class={`nova-rsvp-nav-chevron is-back${shown?.dir === -1 ? ' is-on' : ''}`} aria-hidden="true">
        ‹
      </span>
      <span class={`nova-rsvp-nav-chevron is-forward${shown?.dir === 1 ? ' is-on' : ''}`} aria-hidden="true">
        ›
      </span>
    </>
  );
}

export interface TouchHintProps {
  engine: IReaderEngine;
  playing: boolean;
  /** Speed by vertical drag is on (no hint for the visible buttons) */
  speedDrag: boolean;
}

/** Which hint the current state calls for, if any has not retired yet */
export function pickTouchHint(playing: boolean, speedDrag: boolean): HintId | null {
  if (playing) {
    if (speedDrag && hintActive('speedDrag')) return 'speedDrag';
    if (hintActive('peek')) return 'peek';
    return null;
  }
  return hintActive('wordNav') ? 'wordNav' : null;
}

/** A quiet line at the foot of the stage for a few seconds after playing / pausing */
export function TouchHint({ engine, playing, speedDrag }: TouchHintProps) {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    void loadHints();
  }, []);
  const id = pickTouchHint(playing, speedDrag);
  useEffect(() => {
    if (!id) return;
    setFresh(true);
    const t = setTimeout(() => setFresh(false), TOUCH_HINT_MS);
    return () => clearTimeout(t);
  }, [playing, id]);
  // The blink hint uses the same spot
  const blinking = engine.nudge.value?.kind === 'blink';
  const text = id && id !== 'blink' ? HINT_TEXT[id] : '';
  const on = Boolean(id) && fresh && !blinking;
  return (
    <div class={`nova-rsvp-touch-hint${on ? ' is-on' : ''}`} aria-hidden="true">
      {text}
    </div>
  );
}

/** Hold a button: first repeat after this, then faster down to the floor */
const BUTTON_REPEAT_DELAY_MS = 420;
const BUTTON_REPEAT_FIRST_MS = 160;
const BUTTON_REPEAT_MIN_MS = 60;

/** Option 1d: large - / + below the word; tap = one step, hold repeats */
export function SpeedButtons({ engine }: { engine: IReaderEngine }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressed = useRef<number | null>(null);
  const step = (dir: -1 | 1) => engine.adjustSpeed(dir * engine.settings.value.wpmStep);
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (pressed.current !== null) endSpeedStroke();
    pressed.current = null;
  };
  useEffect(() => stop, []);
  const down = (dir: -1 | 1) => (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    stop();
    pressed.current = e.pointerId;
    beginSpeedStroke();
    step(dir);
    let n = 0;
    const again = () => {
      step(dir);
      n++;
      timer.current = setTimeout(again, Math.max(BUTTON_REPEAT_MIN_MS, BUTTON_REPEAT_FIRST_MS - n * 10));
    };
    timer.current = setTimeout(again, BUTTON_REPEAT_DELAY_MS);
  };
  // Keyboard activation (Enter / Space on a focused button): one step
  const click = (dir: -1 | 1) => (e: MouseEvent) => {
    if (e.detail === 0) step(dir);
  };
  const button = (dir: -1 | 1, label: string, sub: string) => (
    <button
      type="button"
      class={`nova-rsvp-speed-btn ${dir < 0 ? 'is-slower' : 'is-faster'}`}
      aria-label={dir < 0 ? 'Slower' : 'Faster'}
      onPointerDown={down(dir)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onClick={click(dir)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span aria-hidden="true">{label}</span>
      <small aria-hidden="true">{sub}</small>
    </button>
  );
  return (
    <div class="nova-rsvp-speed-btns">
      {button(-1, '−', 'slower')}
      {button(1, '+', 'faster')}
    </div>
  );
}
