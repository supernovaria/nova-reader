/**
 * Reading statistics as stored by the background worker (storage.local, STORAGE_KEYS.stats),
 * in the shape of storage/stats-store.ts: { v: 1, total: {w,ms,f}, days: { 'YYYY-MM-DD': {w,ms,f} },
 * months: { 'YYYY-MM': {w,ms,f} } }. Read here as word counts for the view.
 * Day keys are local dates. Read-only here; the worker is the only writer.
 */
import { useEffect, useState } from 'preact/hooks';
import { STORAGE_KEYS } from '../../shared/constants';

export interface StatsDay {
  /** words */
  w: number;
  /** active reading ms */
  ms: number;
  /** texts finished */
  f?: number;
}

export interface StoredStats {
  v: 1;
  total: number;
  days: Record<string, StatsDay>;
  months: Record<string, number>;
}

export const EMPTY_STATS: StoredStats = { v: 1, total: 0, days: {}, months: {} };

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

/** A stored cell ({w, ms, f}) or a bare word count, as words */
function words(v: unknown): number {
  if (v && typeof v === 'object') return num((v as Record<string, unknown>).w);
  return num(v);
}

export function sanitizeStats(raw: unknown): StoredStats {
  if (!raw || typeof raw !== 'object') return EMPTY_STATS;
  const r = raw as Record<string, unknown>;
  const days: Record<string, StatsDay> = {};
  if (r.days && typeof r.days === 'object') {
    for (const [k, v] of Object.entries(r.days as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') continue;
      const d = v as Record<string, unknown>;
      days[k] = { w: num(d.w), ms: num(d.ms), f: num(d.f) };
    }
  }
  const months: Record<string, number> = {};
  if (r.months && typeof r.months === 'object') {
    for (const [k, v] of Object.entries(r.months as Record<string, unknown>)) {
      if (/^\d{4}-\d{2}$/.test(k)) months[k] = words(v);
    }
  }
  return { v: 1, total: words(r.total), days, months };
}

export function dayKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

export interface StatsSummary {
  today: number;
  week: number;
  month: number;
  total: number;
  /** words per day, oldest first, the last entry is today */
  last30: { key: string; words: number }[];
  /** average wpm per week (Monday start), oldest first, last 8 weeks; 0 = no reading */
  weeklyWpm: number[];
}

/** Weeks start on Monday */
export function summarizeStats(stats: StoredStats, now: Date = new Date()): StatsSummary {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const w = (d: Date) => stats.days[dayKey(d)]?.w ?? 0;
  const weekday = (today.getDay() + 6) % 7; // Monday 0
  let week = 0;
  for (let i = 0; i <= weekday; i++) week += w(addDays(today, -i));
  const monthPrefix = dayKey(today).slice(0, 7);
  let month = 0;
  for (const [k, v] of Object.entries(stats.days)) if (k.startsWith(monthPrefix)) month += v.w;
  if (month === 0) month = stats.months[monthPrefix] ?? 0;

  const last30 = Array.from({ length: 30 }, (_, i) => {
    const d = addDays(today, i - 29);
    return { key: dayKey(d), words: w(d) };
  });

  const weekStart = addDays(today, -weekday);
  const weeklyWpm = Array.from({ length: 8 }, (_, i) => {
    const start = addDays(weekStart, (i - 7) * 7);
    let words = 0;
    let ms = 0;
    for (let j = 0; j < 7; j++) {
      const day = stats.days[dayKey(addDays(start, j))];
      if (day) {
        words += day.w;
        ms += day.ms;
      }
    }
    return ms > 0 ? Math.round(words / (ms / 60000)) : 0;
  });

  return { today: w(today), week, month, total: stats.total, last30, weeklyWpm };
}

/** The stored statistics, kept current through storage.onChanged */
export function useReadingStats(): StoredStats {
  const [stats, setStats] = useState<StoredStats>(EMPTY_STATS);
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    let alive = true;
    void chrome.storage.local
      .get(STORAGE_KEYS.stats)
      .then((got) => {
        if (alive) setStats(sanitizeStats(got[STORAGE_KEYS.stats]));
      })
      .catch(() => undefined);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[STORAGE_KEYS.stats]) return;
      setStats(sanitizeStats(changes[STORAGE_KEYS.stats].newValue));
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  return stats;
}
