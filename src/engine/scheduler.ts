export interface PlaybackScheduler {
  start(tick: () => number | null): void;
  stop(): void;
  reschedule(delayMs: number): void;
  readonly isRunning: boolean;
}

const MAX_DRIFT_MS = 250;
const MIN_TIMEOUT_MS = 4;

/**
 * Drift-compensated performance.now() playback clock.
 * Resets baseline if tab sleep / GC stalls drift past 250ms to prevent word bursts.
 */
export function createPlaybackScheduler(): PlaybackScheduler {
  let running = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let expectedNext = 0;
  let activeTick: (() => number | null) | null = null;

  function clearTimer(): void {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  function scheduleNext(delay: number): void {
    const now = performance.now();
    const drift = now - expectedNext;
    if (drift > MAX_DRIFT_MS || expectedNext === 0) {
      expectedNext = now + delay;
    } else {
      expectedNext += delay;
    }
    const waitMs = Math.max(MIN_TIMEOUT_MS, expectedNext - performance.now());
    timerId = setTimeout(runStep, waitMs);
  }

  function runStep(): void {
    timerId = null;
    if (!running || !activeTick) return;
    const delay = activeTick();
    if (!running || delay === null || !Number.isFinite(delay)) {
      stop();
      return;
    }
    scheduleNext(Math.max(0, delay));
  }

  function start(tick: () => number | null): void {
    stop();
    running = true;
    activeTick = tick;
    expectedNext = performance.now();
    runStep();
  }

  function stop(): void {
    running = false;
    activeTick = null;
    expectedNext = 0;
    clearTimer();
  }

  function reschedule(delayMs: number): void {
    if (!running || !activeTick) return;
    clearTimer();
    const safeDelay = Math.max(0, delayMs);
    expectedNext = performance.now() + safeDelay;
    const waitMs = Math.max(MIN_TIMEOUT_MS, safeDelay);
    timerId = setTimeout(runStep, waitMs);
  }

  return {
    start,
    stop,
    reschedule,
    get isRunning() {
      return running;
    },
  };
}

/**
 * Attaches visibilitychange (hidden) and window blur listeners to auto-pause playback.
 */
export function attachAutoPauseListeners(onBlurPause: () => void): () => void {
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      onBlurPause();
    }
  };
  const onWindowBlur = () => {
    onBlurPause();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur);
  }

  return () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', onWindowBlur);
    }
  };
}
