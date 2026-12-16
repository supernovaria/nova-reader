import type { NovaSettings } from './settings';

/** Flash-style blink cue: quick in, short hold, slower out (ms) */
export const BLINK_FLASH_IN_MS = 80;
export const BLINK_FLASH_HOLD_MS = 60;
export const BLINK_FLASH_OUT_MS = 180;

/** Both flash styles share the flash timing */
export function isFlashStyle(style: NovaSettings['blinkNudgeStyle']): boolean {
  return style === 'flash' || style === 'flash-invert';
}

type BlinkSettings = Pick<NovaSettings, 'blinkNudgeStyle' | 'blinkNudgeFadeOutMs' | 'blinkNudgeHoldMs' | 'blinkNudgeFadeInMs'>;

/** How long progression waits for one blink cue in the chosen style */
export function blinkNudgeTotalMs(s: BlinkSettings): number {
  if (isFlashStyle(s.blinkNudgeStyle)) return BLINK_FLASH_IN_MS + BLINK_FLASH_HOLD_MS + BLINK_FLASH_OUT_MS;
  return s.blinkNudgeFadeOutMs + s.blinkNudgeHoldMs + s.blinkNudgeFadeInMs;
}
