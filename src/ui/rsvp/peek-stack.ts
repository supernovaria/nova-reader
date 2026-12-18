/**
 * RSVP focal point and the paused "peek stack": on a portrait or narrow stage the words
 * before and after the current one are shown one per line above and below it, instead
 * of beside it (where a phone has no room for them).
 */

/** Where the focal point may go, in percent of the stage width (setting `rsvpFocalPoint`) */
export const FOCAL_MIN = 35;
export const FOCAL_MAX = 55;

/** The focal point as a fraction of the width (bad values fall back to 46 %) */
export function focalFraction(percent: number): number {
  const p = Number.isFinite(percent) ? percent : 46;
  return Math.max(FOCAL_MIN, Math.min(FOCAL_MAX, p)) / 100;
}

/** Below this width, or taller than wide, the stage stacks the paused context */
export const STACK_MAX_WIDTH = 640;

export function isStackedStage(width: number, height: number): boolean {
  if (!(width > 0)) return false;
  return width < STACK_MAX_WIDTH || width < height;
}

/**
 * How stacked words line up: 'orp' puts every word's pivot letter on the word's pivot
 * column (the eye stays on one vertical line); 'left' starts every word at that column.
 */
export const STACK_ALIGN: 'orp' | 'left' = 'orp';

/** Words above (before) and below (after) the current one */
export const STACK_ROWS = {
  full: { before: 4, after: 5 },
  /** Split's upper half has less height */
  compact: { before: 2, after: 3 },
} as const;

/** Opacity of a stacked word `distance` words away from the current one */
export function stackOpacity(distance: number): number {
  const d = Math.max(1, distance);
  return Math.round(0.42 * 0.7 ** (d - 1) * 1000) / 1000;
}
