import type { NovaSettings } from './settings';

/**
 * "Ease in after a pause": one strength in place of the six resume / back-step values
 * of 3.6 (short / medium pause thresholds and start speeds, back-step pause and words).
 * Each level is a fixed row; `normal` is exactly the 3.6 defaults.
 */
export type ResumeEaseStrength = 'off' | 'light' | 'normal' | 'strong';

export interface ResumeEaseValues {
  /** A pause up to this long restarts at quickFraction of the speed */
  quickMs: number;
  quickFraction: number;
  /** …up to this long at mediumFraction; longer pauses use the ramp-up start speed */
  mediumMs: number;
  mediumFraction: number;
  /** With "Step back on resume", a pause at least this long starts backStepWords earlier */
  backStepMinPauseMs: number;
  backStepWords: number;
}

export const RESUME_EASE_LEVELS: Readonly<Record<ResumeEaseStrength, ResumeEaseValues>> = {
  // Off: any pause resumes at full speed on the same word (the ramp when starting
  // fresh stays under the Ramp-up settings)
  off: {
    quickMs: Number.MAX_SAFE_INTEGER,
    quickFraction: 1,
    mediumMs: Number.MAX_SAFE_INTEGER,
    mediumFraction: 1,
    backStepMinPauseMs: Number.POSITIVE_INFINITY,
    backStepWords: 0,
  },
  light: { quickMs: 1000, quickFraction: 0.9, mediumMs: 2000, mediumFraction: 0.8, backStepMinPauseMs: 5000, backStepWords: 1 },
  // The 3.6 defaults
  normal: { quickMs: 1000, quickFraction: 0.8, mediumMs: 2000, mediumFraction: 0.65, backStepMinPauseMs: 3000, backStepWords: 2 },
  strong: { quickMs: 1000, quickFraction: 0.7, mediumMs: 2000, mediumFraction: 0.5, backStepMinPauseMs: 2000, backStepWords: 3 },
};

export const RESUME_EASE_DEFAULT: ResumeEaseStrength = 'normal';

export function resumeEase(s: Pick<NovaSettings, 'resumeEaseStrength'>): ResumeEaseValues {
  return RESUME_EASE_LEVELS[s.resumeEaseStrength] ?? RESUME_EASE_LEVELS[RESUME_EASE_DEFAULT];
}

function finite(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/** Spread of each fine value between off and normal, so the distances are comparable */
const SCALE = { quickFraction: 0.2, mediumFraction: 0.35, backStepWords: 2 } as const;

/**
 * Migration only: the level nearest the stored 3.6 fine values (start speeds after a
 * short / medium pause, and words stepped back when back-step was on). Thresholds are
 * the same at every level and don't count. Undefined when none was stored; a tie goes
 * to the level nearer normal.
 */
export function resumeEaseFromLegacy(raw: Record<string, unknown>): ResumeEaseStrength | undefined {
  const stored: Partial<Record<keyof typeof SCALE, number>> = {
    quickFraction: finite(raw.resumeQuickFraction),
    mediumFraction: finite(raw.resumeMediumFraction),
    backStepWords: raw.backStepOnResume === false ? undefined : finite(raw.backStepWords),
  };
  const keys = (Object.keys(SCALE) as (keyof typeof SCALE)[]).filter((k) => stored[k] !== undefined);
  if (keys.length === 0) return undefined;
  let best: ResumeEaseStrength = RESUME_EASE_DEFAULT;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const level of ['normal', 'light', 'strong', 'off'] as const) {
    const row = RESUME_EASE_LEVELS[level];
    let dist = 0;
    for (const k of keys) dist += Math.abs(stored[k]! - row[k]) / SCALE[k];
    if (dist < bestDist - 1e-9) {
      best = level;
      bestDist = dist;
    }
  }
  return best;
}
