import type { NovaSettings } from './settings';

/** Flash-style blink cue: quick in, short hold, slower out (ms) */
export const BLINK_FLASH_IN_MS = 80;
export const BLINK_FLASH_HOLD_MS = 60;
export const BLINK_FLASH_OUT_MS = 180;

/** Default blink length (fade cue): 250 ms out + 400 ms hold + 250 ms in, as in 3.6 */
export const BLINK_LENGTH_DEFAULT_MS = 900;
/** Each fade takes this share of the length; the hold gets the rest (250 / 900 as in 3.6) */
const BLINK_FADE_SHARE = 250 / 900;

/** Both flash styles share the flash timing */
export function isFlashStyle(style: NovaSettings['blinkNudgeStyle']): boolean {
  return style === 'flash' || style === 'flash-invert';
}

export interface BlinkFadeTimings {
  fadeOutMs: number;
  holdMs: number;
  fadeInMs: number;
}

/**
 * The fade cue's three phases from the one "Blink length" setting, by fixed ratios:
 * 900 ms gives exactly 250 / 400 / 250 (the 3.6 defaults). The phases always add up
 * to the length.
 */
export function blinkFadeTimings(lengthMs: number): BlinkFadeTimings {
  const length = Math.max(0, Math.round(lengthMs));
  const fade = Math.round(length * BLINK_FADE_SHARE);
  return { fadeOutMs: fade, holdMs: length - 2 * fade, fadeInMs: fade };
}

type BlinkSettings = Pick<NovaSettings, 'blinkNudgeStyle' | 'blinkNudgeLengthMs'>;

/** How long progression waits for one blink cue in the chosen style */
export function blinkNudgeTotalMs(s: BlinkSettings): number {
  if (isFlashStyle(s.blinkNudgeStyle)) return BLINK_FLASH_IN_MS + BLINK_FLASH_HOLD_MS + BLINK_FLASH_OUT_MS;
  const t = blinkFadeTimings(s.blinkNudgeLengthMs);
  return t.fadeOutMs + t.holdMs + t.fadeInMs;
}

/** The three fine keys of 3.6 and earlier: [key, default before settings v4, default since v4] */
const LEGACY_BLINK_KEYS = [
  ['blinkNudgeFadeOutMs', 150, 250],
  ['blinkNudgeHoldMs', 300, 400],
  ['blinkNudgeFadeInMs', 150, 250],
] as const;

function finite(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/**
 * Migration only: the blink length closest to what the stored fine values add up to
 * (to the nearest 50 ms). Undefined when none of them was stored. A value a pre-v4
 * build stored that still equals its old default counts as the v4 default, as the v4
 * settings step did.
 */
export function blinkLengthFromLegacy(raw: Record<string, unknown>, storedVersion: number): number | undefined {
  if (!LEGACY_BLINK_KEYS.some(([k]) => finite(raw[k]) !== undefined)) return undefined;
  let total = 0;
  for (const [key, oldDefault, def] of LEGACY_BLINK_KEYS) {
    let v = finite(raw[key]) ?? def;
    if (storedVersion < 4 && v === oldDefault) v = def;
    total += Math.max(0, v);
  }
  return Math.round(total / 50) * 50;
}
