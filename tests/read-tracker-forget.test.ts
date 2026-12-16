import { describe, expect, it } from 'vitest';
import { ReadTracker } from '../src/engine/read-tracker';
import { applyStatsDelta, emptyStats } from '../src/storage/stats-store';

describe('ReadTracker.forget', () => {
  it('takes back counted words and reports them as a negative delta', () => {
    const t = new ReadTracker();
    t.reset(100);
    t.advance(0, 50, 'paced', 0, () => true);
    expect(t.takeDelta().words).toBe(50);
    expect(t.forget(10, 30)).toBe(20);
    expect(t.words).toBe(30);
    expect(t.takeDelta().words).toBe(-20);
    // forgotten tokens can count again
    t.advance(10, 20, 'paced', 0, () => true);
    expect(t.words).toBe(40);
  });

  it('stats never go below zero when words are taken back', () => {
    const now = new Date(2026, 11, 16);
    let s = applyStatsDelta(emptyStats(), { day: '2026-12-16', words: 30, activeMs: 0, finished: false }, now);
    s = applyStatsDelta(s, { day: '2026-12-16', words: -50, activeMs: 0, finished: false }, now);
    expect(s.days['2026-12-16'].w).toBe(0);
    expect(s.total.w).toBe(0);
  });
});
