import { STORAGE_KEYS } from '../shared/constants';

/** w: words, ms: active reading time, f: texts finished */
export interface StatsCell {
  w: number;
  ms: number;
  f: number;
}

export interface StatsData {
  v: 1;
  total: StatsCell;
  /** Local day 'YYYY-MM-DD' -> totals; days older than DAY_RETENTION fold into months */
  days: Record<string, StatsCell>;
  /** 'YYYY-MM' -> totals of folded days */
  months: Record<string, StatsCell>;
}

export interface StatsDelta {
  day: string;
  words: number;
  activeMs: number;
  finished?: boolean;
}

export interface StatsSummary {
  today: StatsCell;
  /** Monday to today */
  week: StatsCell;
  /** Calendar month to today */
  month: StatsCell;
  total: StatsCell;
  /** Last 30 days, oldest first; wpm is null on days without timed reading */
  trend: { day: string; words: number; wpm: number | null }[];
}

const DAY_RETENTION = 400;
const TREND_DAYS = 30;

const emptyCell = (): StatsCell => ({ w: 0, ms: 0, f: 0 });

export function emptyStats(): StatsData {
  return { v: 1, total: emptyCell(), days: {}, months: {} };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local-time day key */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

function addTo(cell: StatsCell, w: number, ms: number, f: number): void {
  // words can be taken back (a section marked unread after it was counted), never below 0
  cell.w = Math.max(0, cell.w + w);
  cell.ms += ms;
  cell.f += f;
}

function asCell(v: unknown): StatsCell {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<StatsCell>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return { w: num(o.w), ms: num(o.ms), f: num(o.f) };
}

/** Whatever storage held, as valid StatsData */
export function normalizeStats(raw: unknown): StatsData {
  const o = raw && typeof raw === 'object' ? (raw as Partial<StatsData>) : null;
  if (!o || o.v !== 1) return emptyStats();
  const days: Record<string, StatsCell> = {};
  for (const [k, v] of Object.entries(o.days ?? {})) if (/^\d{4}-\d{2}-\d{2}$/.test(k)) days[k] = asCell(v);
  const months: Record<string, StatsCell> = {};
  for (const [k, v] of Object.entries(o.months ?? {})) if (/^\d{4}-\d{2}$/.test(k)) months[k] = asCell(v);
  return { v: 1, total: asCell(o.total), days, months };
}

/** Adds one report and folds days older than the retention window into their month */
export function applyStatsDelta(data: StatsData, delta: StatsDelta, now: Date): StatsData {
  const next: StatsData = {
    v: 1,
    total: { ...data.total },
    days: { ...data.days },
    months: { ...data.months },
  };
  // Negative: words taken back this sitting (marked unread after being counted)
  const words = Math.round(delta.words) || 0;
  const ms = Math.max(0, Math.round(delta.activeMs) || 0);
  const f = delta.finished ? 1 : 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(delta.day) && (words || ms || f)) {
    const cell = { ...(next.days[delta.day] ?? emptyCell()) };
    addTo(cell, words, ms, f);
    next.days[delta.day] = cell;
    addTo(next.total, words, ms, f);
  }
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAY_RETENTION);
  for (const [k, cell] of Object.entries(next.days)) {
    if (parseDay(k) >= cutoff) continue;
    const mk = k.slice(0, 7);
    const m = { ...(next.months[mk] ?? emptyCell()) };
    addTo(m, cell.w, cell.ms, cell.f);
    next.months[mk] = m;
    delete next.days[k];
  }
  return next;
}

export function summarizeStats(data: StatsData, now: Date): StatsSummary {
  const today = dayKey(now);
  const dow = (now.getDay() + 6) % 7; // Monday = 0
  const weekStart = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow));
  const monthPrefix = today.slice(0, 7);
  const sum: StatsSummary = {
    today: { ...(data.days[today] ?? emptyCell()) },
    week: emptyCell(),
    month: emptyCell(),
    total: { ...data.total },
    trend: [],
  };
  for (const [k, cell] of Object.entries(data.days)) {
    if (k > today) continue;
    if (k >= weekStart) addTo(sum.week, cell.w, cell.ms, cell.f);
    if (k.startsWith(monthPrefix)) addTo(sum.month, cell.w, cell.ms, cell.f);
  }
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    const k = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
    const cell = data.days[k];
    const wpm = cell && cell.ms >= 30_000 ? Math.round((cell.w * 60_000) / cell.ms) : null;
    sum.trend.push({ day: k, words: cell?.w ?? 0, wpm });
  }
  return sum;
}

// ---- chrome.storage.local access ----

function localArea(): chrome.storage.StorageArea | null {
  return typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
}

export async function loadStats(): Promise<StatsData> {
  const area = localArea();
  if (!area) return emptyStats();
  try {
    const got = await area.get(STORAGE_KEYS.stats);
    return normalizeStats(got?.[STORAGE_KEYS.stats]);
  } catch {
    return emptyStats();
  }
}

export function onStatsChanged(cb: (data: StatsData) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => undefined;
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[STORAGE_KEYS.stats]) cb(normalizeStats(changes[STORAGE_KEYS.stats].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

let writeChain: Promise<void> = Promise.resolve();

/**
 * Background worker only: the single writer of the statistics. Writes are chained so
 * reports arriving together from several reader pages never overwrite each other.
 */
export function writeStatsDelta(delta: StatsDelta, now: Date = new Date()): Promise<void> {
  writeChain = writeChain
    .catch(() => undefined)
    .then(async () => {
      const area = localArea();
      if (!area) return;
      const current = await loadStats();
      await area.set({ [STORAGE_KEYS.stats]: applyStatsDelta(current, delta, now) });
    });
  return writeChain;
}

/** Reader pages: report words read to the background worker (fire and forget) */
export function sendStatsDelta(delta: StatsDelta): void {
  if (delta.words <= 0 && delta.activeMs <= 0 && !delta.finished) return;
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const p = chrome.runtime.sendMessage({ type: 'NOVA_STATS_ADD', ...delta }) as unknown;
    if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(() => undefined);
  } catch {
    // Extension context gone (reloaded): nothing to report to
  }
}
