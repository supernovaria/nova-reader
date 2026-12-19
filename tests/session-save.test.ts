import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine, SESSION_SAVE_PLAYING_MS } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { ReadingSession } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { storageClient } from '../src/storage/storage-client';

/** Even pacing (no pause is longer than the old 400 ms debounce), nothing that stops playback */
const even = {
  ...DEFAULT_SETTINGS,
  wpm: 300,
  periodDelayMultiplier: 1,
  commaDelayMultiplier: 1,
  semicolonDelayMultiplier: 1,
  colonDelayMultiplier: 1,
  paragraphDelayMultiplier: 1,
  headingDelayMultiplier: 1,
  headingPauseMs: 0,
  adaptivePacing: false,
  blinkNudge: false,
  restNudge: false,
  backStepOnResume: false,
  rampUpWords: 0,
  ttsEnabled: false,
  autoPauseOnBlur: false,
  completionEffect: 'off' as const,
};

const doc = () =>
  assembleDocument(
    ingestMarkdown(`# T\n\n${'plain words follow one another here '.repeat(400)}`, { title: 'T' }),
  );

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('session save timing', () => {
  let engine: ReaderEngine;
  let saves: ReadingSession[];

  beforeEach(async () => {
    updateSettings(even);
    saves = [];
    vi.spyOn(storageClient, 'saveSession').mockImplementation(async (s: ReadingSession) => {
      saves.push(s);
    });
    engine = new ReaderEngine();
    await engine.loadDocument(doc(), 0);
    engine.setMode('rsvp');
    // Write what loading and the mode change left pending, then start counting
    await engine.saveSessionNow();
    vi.useFakeTimers();
    saves.length = 0;
  });

  afterEach(async () => {
    engine.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  it('continuous playback writes the position within the throttle window, not only on pause', () => {
    engine.play();
    vi.advanceTimersByTime(SESSION_SAVE_PLAYING_MS + 300);
    expect(engine.playing.value).toBe(true);
    expect(saves.length).toBe(1);
    expect(saves[0].tokenIndex).toBeGreaterThan(5);
    // And again in the next window, at a later word
    vi.advanceTimersByTime(SESSION_SAVE_PLAYING_MS);
    expect(saves.length).toBe(2);
    expect(saves[1].tokenIndex).toBeGreaterThan(saves[0].tokenIndex);
    // Not every word: 8+ s at 300 WPM is ~40 words, two writes
    expect(engine.currentIndex.value).toBeGreaterThan(30);
  });

  it('pause still writes at once', () => {
    engine.play();
    vi.advanceTimersByTime(1000);
    expect(saves.length).toBe(0);
    engine.pause();
    expect(saves.length).toBe(1);
    expect(saves[0].tokenIndex).toBe(engine.currentIndex.value);
    // The pending playback timer has nothing left to write
    vi.advanceTimersByTime(SESSION_SAVE_PLAYING_MS);
    expect(saves.length).toBe(1);
  });

  it('hiding the page flushes a pending save (tab closed or discarded during playback)', () => {
    engine.play();
    vi.advanceTimersByTime(1500);
    expect(saves.length).toBe(0);
    setHidden(true);
    expect(saves.length).toBe(1);
    expect(saves[0].tokenIndex).toBe(engine.currentIndex.value);
    // autoPauseOnBlur is off here: playback went on, and nothing is written twice
    expect(engine.playing.value).toBe(true);
    setHidden(false);
  });

  it('hiding with nothing pending writes nothing', () => {
    setHidden(true);
    expect(saves.length).toBe(0);
  });

  it('idle: a burst of moves is written once, after the debounce', () => {
    for (let i = 1; i <= 10; i++) {
      engine.seekToToken(i * 3);
      vi.advanceTimersByTime(100);
    }
    expect(saves.length).toBe(0);
    vi.advanceTimersByTime(400);
    expect(saves.length).toBe(1);
    expect(saves[0].tokenIndex).toBe(engine.currentIndex.value);
  });
});
