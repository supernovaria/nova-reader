/** Scrolling faster than this does not count as reading */
export const SCROLL_WPM_CAP = 1000;
/** Time before a scroll that can count as reading it (a reader who left the tab is not reading) */
const MAX_SCROLL_CREDIT_MS = 120_000;
/** Gaps between scroll moves longer than this are not counted as reading time */
const MAX_SCROLL_ACTIVE_GAP_MS = 30_000;

export type ReadSource = 'paced' | 'scroll';

/**
 * Words read in one sitting. Each token counts once (re-reading or scrolling back and
 * forth adds nothing), and scrolling only counts at up to SCROLL_WPM_CAP words a minute
 * of elapsed time, so flinging through a text is not "reading" it.
 */
export class ReadTracker {
  private seen: Uint8Array = new Uint8Array(0);
  private _words = 0;
  private _activeMs = 0;
  private reportedWords = 0;
  private reportedMs = 0;
  private lastScrollAt: number | null = null;

  reset(tokenCount: number): void {
    this.seen = new Uint8Array(Math.max(0, tokenCount));
    this._words = 0;
    this._activeMs = 0;
    this.reportedWords = 0;
    this.reportedMs = 0;
    this.lastScrollAt = null;
  }

  get words(): number {
    return this._words;
  }

  get activeMs(): number {
    return this._activeMs;
  }

  /**
   * Marks tokens [from, to) as read. `isWord(i)` says whether token i counts (not media,
   * not a hidden citation or a collapsed section). Returns the words newly counted.
   */
  advance(from: number, to: number, source: ReadSource, now: number, isWord: (i: number) => boolean): number {
    const lo = Math.max(0, Math.min(from, to));
    const hi = Math.min(this.seen.length, Math.max(from, to));
    let budget = Infinity;
    if (source === 'scroll') {
      const last = this.lastScrollAt;
      this.lastScrollAt = now;
      const elapsed = last === null ? 0 : Math.max(0, now - last);
      budget = Math.floor((Math.min(elapsed, MAX_SCROLL_CREDIT_MS) * SCROLL_WPM_CAP) / 60_000);
      if (last !== null && elapsed <= MAX_SCROLL_ACTIVE_GAP_MS) this._activeMs += elapsed;
    }
    let added = 0;
    for (let i = lo; i < hi && added < budget; i++) {
      if (this.seen[i]) continue;
      if (!isWord(i)) continue;
      this.seen[i] = 1;
      added++;
    }
    this._words += added;
    return added;
  }

  /**
   * Un-counts tokens [from, to) read this sitting (a section marked unread). Returns the
   * words taken back; the next takeDelta reports them as a negative count.
   */
  forget(from: number, to: number): number {
    const lo = Math.max(0, Math.min(from, to));
    const hi = Math.min(this.seen.length, Math.max(from, to));
    let removed = 0;
    for (let i = lo; i < hi; i++) {
      if (!this.seen[i]) continue;
      this.seen[i] = 0;
      removed++;
    }
    this._words -= removed;
    return removed;
  }

  /** Paced reading time (scroll time is counted inside advance) */
  addActiveMs(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) this._activeMs += ms;
  }

  /** What has not been reported yet; marks it reported */
  takeDelta(): { words: number; activeMs: number } {
    const delta = { words: this._words - this.reportedWords, activeMs: Math.round(this._activeMs - this.reportedMs) };
    this.reportedWords = this._words;
    this.reportedMs += delta.activeMs;
    return delta;
  }
}

/** 0: too little to mark; 1 short, 2 medium, 3 long (words read this sitting) */
export function completionTier(words: number): 0 | 1 | 2 | 3 {
  if (words < 150) return 0;
  if (words < 800) return 1;
  if (words <= 3000) return 2;
  return 3;
}

/**
 * Share of the main-text words between where a sitting started and the end that must be
 * read this sitting before reaching the end counts as finishing (completion, celebration,
 * "finished" in the stats). Jumping to the end after a few words is not finishing.
 */
export const FINISH_FAIR_SHARE = 0.5;

/** Whether `wordsRead` this sitting is a fair share of the `wordsToEnd` left when it started */
export function isFairShareRead(wordsRead: number, wordsToEnd: number): boolean {
  if (wordsToEnd <= 0) return false;
  return wordsRead >= wordsToEnd * FINISH_FAIR_SHARE;
}
