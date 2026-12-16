import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, validateSettings } from '../src/shared/setting-descriptors';
import {
  burnParams,
  celebrationIntensity,
  centredNumberX,
  createBurn,
  createConfetti,
  NUMBER_MIN_INTENSITY,
  parseColor,
  rng,
  type Palette,
} from '../src/ui/feedback/celebrate';

const PAL: Palette = {
  orp: 'rgb(217,56,58)',
  muted: ['#111', '#222', '#333', '#444', '#555'],
  heat: Array.from({ length: 21 }, () => '#f00'),
  hotRGB: '226,124,36',
};

describe('finishing effect setting', () => {
  it('defaults to the burning line and accepts the three values', () => {
    expect(DEFAULT_SETTINGS.completionEffect).toBe('burn');
    expect(validateSettings({ ...DEFAULT_SETTINGS, completionEffect: 'confetti' }).completionEffect).toBe('confetti');
    expect(validateSettings({ ...DEFAULT_SETTINGS, completionEffect: 'off' }).completionEffect).toBe('off');
    expect(validateSettings({ ...DEFAULT_SETTINGS, completionEffect: 'fireworks' }).completionEffect).toBe('burn');
  });

  it('an install from before the setting existed gets the default and keeps its switch', () => {
    const stored: Record<string, unknown> = { ...DEFAULT_SETTINGS, completionReward: false };
    delete stored.completionEffect;
    const v = validateSettings(stored);
    expect(v.completionEffect).toBe('burn');
    expect(v.completionReward).toBe(false);
  });
});

describe('finishing effect intensity', () => {
  it('maps words read on the gallery scale', () => {
    expect(celebrationIntensity(0)).toBe(0);
    expect(celebrationIntensity(50)).toBe(0);
    expect(celebrationIntensity(300)).toBeCloseTo(0.1);
    expect(celebrationIntensity(3000)).toBeCloseTo(0.5);
    expect(celebrationIntensity(15000)).toBe(1);
    expect(celebrationIntensity(40000)).toBe(1);
    expect(celebrationIntensity(Number.NaN)).toBe(0);
    // monotonic
    let prev = -1;
    for (const w of [60, 120, 300, 700, 1500, 3000, 6000, 12000, 15000]) {
      const i = celebrationIntensity(w);
      expect(i).toBeGreaterThan(prev);
      prev = i;
    }
  });

  it('skips the number below the threshold and grows it from 20 to 56 px', () => {
    expect(burnParams(NUMBER_MIN_INTENSITY - 0.01).num).toBe(0);
    expect(burnParams(NUMBER_MIN_INTENSITY).num).toBe(20);
    expect(burnParams(1).num).toBe(56);
  });
});

describe('finishing effect geometry', () => {
  it('centres the number on the end of the line, inside the canvas', () => {
    expect(centredNumberX(500, 100, 1200)).toBe(450);
    expect(centredNumberX(1180, 100, 1200)).toBe(1088); // kept 12 px inside the right edge
    expect(centredNumberX(10, 100, 1200)).toBe(12);
  });

  it('ends within 2.5 s at any intensity', () => {
    for (const i of [0, 0.1, 0.5, 1]) {
      const env = { i, words: 3000, w: 1200, h: 800, rule: { x0: 300, x1: 740, y: 500 }, r: rng(7) };
      // jsdom has no canvas 2D context, so the burn runs without the number here
      expect(createBurn(env, PAL, document).T).toBeLessThanOrEqual(2.5);
      expect(createConfetti(env, PAL).T).toBeLessThanOrEqual(2.5);
    }
  });

  it('reads theme colours in every form the browser returns', () => {
    expect(parseColor('#d9383a')).toEqual([217, 56, 58]);
    expect(parseColor('rgb(255, 107, 107)')).toEqual([255, 107, 107]);
    expect(parseColor('rgba(245, 196, 67, 0.34)')).toEqual([245, 196, 67]);
    expect(parseColor('color(srgb 1 0.5 0)')).toEqual([255, 128, 0]);
  });
});
