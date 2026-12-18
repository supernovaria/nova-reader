/**
 * What touch gestures tell the RSVP stage to show: the transient speed readout during a
 * speed stroke (drag or the - / + buttons) and the chevron after a tap on a side.
 * Module signals, so the gesture hook (mounted by ReaderApp) and the stage need no wiring.
 */
import { signal } from '@preact/signals';

export interface SpeedStroke {
  seq: number;
  active: boolean;
  /** Speed when the stroke began (the readout shows the change from it) */
  startWpm: number;
}

export const speedStroke = signal<SpeedStroke>({ seq: 0, active: false, startWpm: 0 });

/** The stage on screen says where the speed comes from (the engine's effective WPM) */
let wpmSource: (() => number) | null = null;

export function registerWpmSource(fn: () => number): () => void {
  wpmSource = fn;
  return () => {
    if (wpmSource === fn) wpmSource = null;
  };
}

/** Called before the stroke's first step, so the start is the speed before it */
export function beginSpeedStroke(): void {
  const prev = speedStroke.value;
  speedStroke.value = { seq: prev.seq + 1, active: true, startWpm: wpmSource?.() ?? 0 };
}

export function endSpeedStroke(): void {
  const prev = speedStroke.value;
  if (prev.active) speedStroke.value = { ...prev, active: false };
}

export interface WordNavFlash {
  seq: number;
  dir: -1 | 1;
}

export const wordNavFlash = signal<WordNavFlash | null>(null);

export function flashWordNav(dir: -1 | 1): void {
  wordNavFlash.value = { seq: (wordNavFlash.value?.seq ?? 0) + 1, dir };
}

/** Change per stroke, as the readout writes it: "+30", "−20", "±0" */
export function strokeDeltaLabel(delta: number): string {
  if (delta === 0) return '±0';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)}`;
}
