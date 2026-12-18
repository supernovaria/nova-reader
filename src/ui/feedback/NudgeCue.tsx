import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { BLINK_FLASH_HOLD_MS, BLINK_FLASH_IN_MS, BLINK_FLASH_OUT_MS, isFlashStyle } from '../../shared/blink';
import type { IReaderEngine, NudgeEvent } from '../../shared/types';
import { readUiState, writeUiState } from '../../storage/settings-store';

export interface NudgeCueProps {
  engine: IReaderEngine;
}

/** How long the rest card asks you to look away */
export const REST_SECONDS = 20;

/** null: not looked up yet (stored in the per-device UI state) */
let blinkHintSeen: boolean | null = null;

/** Tests: forget whether the one-time hint was shown */
export function resetBlinkHintForTests(seen: boolean | null = null): void {
  blinkHintSeen = seen;
}

/**
 * Blink nudge (19D): at a sentence end the engine holds progression and the reading
 * word (RSVP word, Guided pill) fades to the background and back, like an eyelid; with
 * the flash style the whole reading area briefly lightens instead. The first time, a
 * quiet line says what it is for.
 * Rest card (19F): "Look far away" with a whole-second countdown. It can only be
 * skipped by holding Space for the configured time; a tap does nothing.
 */
export function NudgeCue(props: NudgeCueProps) {
  const { engine } = props;
  const settings = engine.settings.value;
  const nudge = engine.nudge.value;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [hintOn, setHintOn] = useState(false);
  const [hintText, setHintText] = useState('blink when the word fades');
  const [rest, setRest] = useState<NudgeEvent | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(REST_SECONDS);
  const [holding, setHolding] = useState(false);
  const restRef = useRef<NudgeEvent | null>(null);
  restRef.current = rest;
  /** How long the one-time hint stays up once shown */
  const hintMsRef = useRef(0);

  // The hint hides on its own timer: the blink effect below is cleaned up as soon as the
  // engine clears the nudge (when the blink ends), which is before the hint is due to go,
  // so a timer owned by that effect was cancelled and the hint stayed on for good.
  useEffect(() => {
    if (!hintOn) return;
    const t = setTimeout(() => setHintOn(false), hintMsRef.current);
    return () => clearTimeout(t);
  }, [hintOn]);

  // ---- Blink ----
  useEffect(() => {
    if (!nudge || nudge.kind !== 'blink') return;
    const viewport = anchorRef.current?.closest('.nova-stage-viewport') as HTMLElement | null;
    if (!viewport) return;
    const reduced =
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Flash: the reading area briefly lightens. Under reduced motion it falls back to the
    // plain fade, which then has no transitions (a static dim).
    const flash = isFlashStyle(settings.blinkNudgeStyle) && !reduced;
    let out: number;
    let back: number;
    let hold: number;
    if (flash) {
      out = BLINK_FLASH_IN_MS;
      back = BLINK_FLASH_OUT_MS;
      hold = BLINK_FLASH_HOLD_MS;
    } else {
      out = reduced ? 0 : settings.blinkNudgeFadeOutMs;
      back = reduced ? 0 : settings.blinkNudgeFadeInMs;
      hold = Math.max(0, nudge.holdMs - settings.blinkNudgeFadeOutMs - settings.blinkNudgeFadeInMs) ||
        settings.blinkNudgeHoldMs;
    }
    if (flash) viewport.setAttribute('data-nova-blink-style', settings.blinkNudgeStyle);
    else viewport.removeAttribute('data-nova-blink-style');
    setHintText(flash ? 'blink when the screen flashes' : 'blink when the word fades');
    viewport.style.setProperty('--nova-blink-out', `${out}ms`);
    viewport.style.setProperty('--nova-blink-in', `${back}ms`);
    viewport.setAttribute('data-nova-blink', 'out');
    const t1 = setTimeout(() => viewport.setAttribute('data-nova-blink', 'in'), out + hold);
    const t2 = setTimeout(() => {
      viewport.removeAttribute('data-nova-blink');
      viewport.removeAttribute('data-nova-blink-style');
    }, out + hold + back);

    const showHint = () => {
      hintMsRef.current = out + hold + back + 1600;
      setHintOn(true);
      void writeUiState({ blinkHintSeen: true });
    };
    if (blinkHintSeen === false) {
      blinkHintSeen = true;
      showHint();
    } else if (blinkHintSeen === null) {
      void readUiState().then((ui) => {
        if (ui.blinkHintSeen === true) {
          blinkHintSeen = true;
          return;
        }
        blinkHintSeen = true;
        showHint();
      });
    }
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      viewport.removeAttribute('data-nova-blink');
      viewport.removeAttribute('data-nova-blink-style');
    };
  }, [nudge?.seq]);

  // ---- Rest ----
  useEffect(() => {
    if (nudge?.kind === 'rest') {
      setRest(nudge);
      setSecondsLeft(REST_SECONDS);
      setHolding(false);
    }
  }, [nudge?.seq]);

  const finish = (outcome: 'done' | 'skipped') => {
    setRest(null);
    setHolding(false);
    engine.finishRest(outcome === 'skipped' ? 'skipped' : 'completed');
  };

  useEffect(() => {
    if (!rest) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const left = REST_SECONDS - Math.floor((Date.now() - started) / 1000);
      if (left <= 0) finish('done');
      else setSecondsLeft(left);
    }, 250);
    return () => clearInterval(timer);
  }, [rest?.seq]);

  // Registered at mount, before the key dispatcher, so Space never reaches play/pause
  // while the rest card is up. Only Esc or a hold of the full length skips.
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const stopHold = () => {
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = null;
      setHolding(false);
    };
    const onDown = (e: KeyboardEvent) => {
      const active = restRef.current;
      if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        if (holdTimer) clearTimeout(holdTimer);
        holdTimer = null;
        finish('skipped');
        return;
      }
      if (e.key !== ' ' || e.repeat || holdTimer) return;
      setHolding(true);
      holdTimer = setTimeout(() => {
        holdTimer = null;
        finish('skipped');
      }, Math.max(500, active.holdMs || engine.settings.value.restNudgeHoldToSkipMs));
    };
    const onUp = (e: KeyboardEvent) => {
      if (!restRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === ' ') stopHold();
    };
    window.addEventListener('keydown', onDown, { capture: true });
    window.addEventListener('keyup', onUp, { capture: true });
    window.addEventListener('blur', stopHold);
    return () => {
      stopHold();
      window.removeEventListener('keydown', onDown, { capture: true });
      window.removeEventListener('keyup', onUp, { capture: true });
      window.removeEventListener('blur', stopHold);
    };
  }, []);

  const holdSeconds = Math.round((rest?.holdMs || settings.restNudgeHoldToSkipMs) / 1000);

  return (
    <>
      <span ref={anchorRef} class="nova-nudge-anchor" aria-hidden="true" />
      <div class="nova-blink-flash" aria-hidden="true" />
      <div class={`nova-blink-hint${hintOn ? ' is-on' : ''}`} aria-hidden={!hintOn}>
        {hintText}
      </div>
      {rest && (
        <div class="nova-rest-card" role="dialog" aria-modal="true" aria-label="Rest your eyes">
          <div class="nova-rest-ring">
            <svg viewBox="0 0 76 76" aria-hidden="true">
              <circle class="nova-rest-track" cx="38" cy="38" r="34" />
              <circle
                key={`arc-${rest.seq}`}
                class="nova-rest-arc"
                cx="38"
                cy="38"
                r="34"
                pathLength={1}
                style={{ animationDuration: `${REST_SECONDS}s` }}
              />
            </svg>
            <span class="nova-rest-count" aria-live="off">
              {secondsLeft}
            </span>
          </div>
          <div class="nova-rest-title">Look far away</div>
          <div class="nova-rest-sub">{holding ? 'Keep holding' : `Hold Space for ${holdSeconds} s or press Esc to skip`}</div>
        </div>
      )}
    </>
  );
}
