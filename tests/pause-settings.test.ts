import { describe, expect, it } from 'vitest';
import { blinkFadeTimings, blinkLengthFromLegacy, blinkNudgeTotalMs } from '../src/shared/blink';
import { RESUME_EASE_LEVELS, resumeEase, resumeEaseFromLegacy } from '../src/shared/resume-ease';
import { descriptorFor, searchSettings, SETTINGS_VERSION } from '../src/shared/setting-descriptors';
import { DEFAULT_SETTINGS, validateSettings, type NovaSettings } from '../src/shared/settings';

/** The six resume / back-step defaults and three blink fades of 3.6.0 */
const V36_RESUME = {
  resumeQuickMs: 1000,
  resumeQuickFraction: 0.8,
  resumeMediumMs: 2000,
  resumeMediumFraction: 0.65,
  backStepMinPauseMs: 3000,
  backStepWords: 2,
};
const V36_BLINK = { blinkNudgeFadeOutMs: 250, blinkNudgeHoldMs: 400, blinkNudgeFadeInMs: 250 };

describe('merged pacing settings (U9)', () => {
  it('derive exactly the 3.6 fine values at the defaults', () => {
    expect(DEFAULT_SETTINGS.blinkNudgeLengthMs).toBe(900);
    expect(blinkFadeTimings(DEFAULT_SETTINGS.blinkNudgeLengthMs)).toEqual({ fadeOutMs: 250, holdMs: 400, fadeInMs: 250 });
    expect(blinkNudgeTotalMs(DEFAULT_SETTINGS)).toBe(900);
    expect(DEFAULT_SETTINGS.resumeEaseStrength).toBe('normal');
    const ease = resumeEase(DEFAULT_SETTINGS);
    expect({
      resumeQuickMs: ease.quickMs,
      resumeQuickFraction: ease.quickFraction,
      resumeMediumMs: ease.mediumMs,
      resumeMediumFraction: ease.mediumFraction,
      backStepMinPauseMs: ease.backStepMinPauseMs,
      backStepWords: ease.backStepWords,
    }).toEqual(V36_RESUME);
  });

  it('blink phases always add up to the length, and flash keeps its own timing', () => {
    for (const len of [200, 450, 900, 1234, 3000]) {
      const t = blinkFadeTimings(len);
      expect(t.fadeOutMs + t.holdMs + t.fadeInMs).toBe(len);
      expect(t.holdMs).toBeGreaterThan(0);
    }
    expect(blinkNudgeTotalMs({ blinkNudgeStyle: 'flash', blinkNudgeLengthMs: 3000 })).toBe(320);
  });

  it('stronger levels ease in more', () => {
    const order = ['off', 'light', 'normal', 'strong'] as const;
    for (let i = 1; i < order.length; i++) {
      const a = RESUME_EASE_LEVELS[order[i - 1]];
      const b = RESUME_EASE_LEVELS[order[i]];
      expect(b.quickFraction).toBeLessThan(a.quickFraction);
      expect(b.mediumFraction).toBeLessThan(a.mediumFraction);
      expect(b.backStepWords).toBeGreaterThan(a.backStepWords);
      expect(b.backStepMinPauseMs).toBeLessThan(a.backStepMinPauseMs);
    }
  });

  describe('migration from 3.6 (settings v4)', () => {
    const v36 = (extra: Record<string, unknown> = {}) =>
      validateSettings({ settingsVersion: 4, ...V36_RESUME, backStepOnResume: true, ...V36_BLINK, ...extra });

    it('maps the 3.6 defaults to the new defaults and leaves the old keys in place', () => {
      const s = v36();
      expect(s.blinkNudgeLengthMs).toBe(900);
      expect(s.resumeEaseStrength).toBe('normal');
      expect(s.settingsVersion).toBe(SETTINGS_VERSION);
      // Passed through untouched for older builds synced to the same storage
      expect(s as unknown as Record<string, unknown>).toMatchObject({ ...V36_RESUME, ...V36_BLINK });
    });

    it('maps customised blink fades to the nearest length (50 ms)', () => {
      expect(v36({ blinkNudgeFadeOutMs: 150, blinkNudgeHoldMs: 300, blinkNudgeFadeInMs: 150 }).blinkNudgeLengthMs).toBe(600);
      expect(v36({ blinkNudgeFadeOutMs: 500, blinkNudgeHoldMs: 1000, blinkNudgeFadeInMs: 500 }).blinkNudgeLengthMs).toBe(2000);
      expect(v36({ blinkNudgeHoldMs: 610 }).blinkNudgeLengthMs).toBe(1100);
      // Out of range: clamped
      expect(v36({ blinkNudgeFadeOutMs: 50, blinkNudgeHoldMs: 0, blinkNudgeFadeInMs: 50 }).blinkNudgeLengthMs).toBe(200);
      // Only one stored: the others count at their defaults
      expect(validateSettings({ settingsVersion: 4, blinkNudgeHoldMs: 800 }).blinkNudgeLengthMs).toBe(1300);
    });

    it('treats pre-v4 old blink defaults as the v4 ones, as the v4 step did', () => {
      const old = { blinkNudgeFadeOutMs: 150, blinkNudgeHoldMs: 300, blinkNudgeFadeInMs: 150 };
      expect(validateSettings({ settingsVersion: 3, ...old }).blinkNudgeLengthMs).toBe(900);
      expect(validateSettings({ ...old }).blinkNudgeLengthMs).toBe(900);
      expect(blinkLengthFromLegacy({}, 4)).toBeUndefined();
    });

    it('maps customised resume values to the nearest level', () => {
      expect(v36({ resumeQuickFraction: 0.9, resumeMediumFraction: 0.8, backStepWords: 1 }).resumeEaseStrength).toBe('light');
      expect(v36({ resumeQuickFraction: 0.7, resumeMediumFraction: 0.5, backStepWords: 3 }).resumeEaseStrength).toBe('strong');
      expect(v36({ resumeQuickFraction: 1, resumeMediumFraction: 1, backStepWords: 1 }).resumeEaseStrength).toBe('off');
      expect(v36({ resumeQuickFraction: 0.3, resumeMediumFraction: 0.2, backStepWords: 8 }).resumeEaseStrength).toBe('strong');
      // Thresholds are the same at every level and don't move it
      expect(v36({ resumeQuickMs: 4000, resumeMediumMs: 9000 }).resumeEaseStrength).toBe('normal');
      // Back-step words don't count when back-step was off
      expect(v36({ backStepOnResume: false, backStepWords: 10 }).resumeEaseStrength).toBe('normal');
      expect(resumeEaseFromLegacy({})).toBeUndefined();
    });

    it('runs once: a stored new value or a v5 store is never re-derived', () => {
      expect(v36({ blinkNudgeLengthMs: 1500, blinkNudgeHoldMs: 1000 }).blinkNudgeLengthMs).toBe(1500);
      expect(v36({ resumeEaseStrength: 'off', backStepWords: 3 }).resumeEaseStrength).toBe('off');
      // An older build changing the old keys later does not override the new setting
      const migrated = v36({ blinkNudgeHoldMs: 1000 });
      expect(migrated.blinkNudgeLengthMs).toBe(1500);
      const again = validateSettings({ ...migrated, blinkNudgeLengthMs: 900, blinkNudgeHoldMs: 2000 } as Record<string, unknown>);
      expect(again.blinkNudgeLengthMs).toBe(900);
      // Round trip is stable
      expect(validateSettings(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
    });
  });

  it('no longer shows the fine rows, and search finds the merged ones', () => {
    for (const key of ['blinkNudgeFadeOutMs', 'blinkNudgeHoldMs', 'blinkNudgeFadeInMs', 'resumeQuickMs', 'resumeQuickFraction', 'resumeMediumMs', 'resumeMediumFraction', 'backStepMinPauseMs', 'backStepWords']) {
      expect(descriptorFor(key as keyof NovaSettings)).toBeUndefined();
    }
    const keys = (q: string) => searchSettings(q).map((d) => d.key);
    expect(keys('fade')).toContain('blinkNudgeLengthMs');
    expect(keys('hold')).toContain('blinkNudgeLengthMs');
    expect(keys('blink length')).toContain('blinkNudgeLengthMs');
    expect(keys('back-step')).toContain('resumeEaseStrength');
    expect(keys('back-step')).toContain('backStepOnResume');
    expect(keys('resume')).toContain('resumeEaseStrength');
    expect(keys('ease in after a pause')).toContain('resumeEaseStrength');
  });
});
