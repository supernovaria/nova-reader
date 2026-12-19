import { describe, expect, it } from 'vitest';
import { formatLeft, formatSpan } from '../src/shared/time-format';

describe('time format', () => {
  it('writes a span one way everywhere', () => {
    expect(formatSpan(0)).toBe('0 min');
    expect(formatSpan(-5)).toBe('0 min');
    expect(formatSpan(Number.NaN)).toBe('0 min');
    expect(formatSpan(Number.POSITIVE_INFINITY)).toBe('0 min');
    expect(formatSpan(45_000)).toBe('under 1 min');
    expect(formatSpan(60_000)).toBe('1 min');
    expect(formatSpan(7 * 60_000 + 10_000)).toBe('7 min');
    expect(formatSpan(59 * 60_000 + 40_000)).toBe('1 h');
    expect(formatSpan(65 * 60_000)).toBe('1 h 5 min');
    expect(formatSpan(120 * 60_000)).toBe('2 h');
  });

  it('adds "left" for time left', () => {
    expect(formatLeft(14 * 60_000)).toBe('14 min left');
    expect(formatLeft(72 * 60_000)).toBe('1 h 12 min left');
    expect(formatLeft(10_000)).toBe('under 1 min left');
  });
});
