import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPrefixMsArrays, getTokenDelayMs, logisticEase } from '../src/engine/timing';
import { DEFAULT_SETTINGS, migrateV1Settings, type NovaSettings } from '../src/shared/settings';
import { TokenFlag, type NovaDocument, type Token } from '../src/shared/types';
import {
  disposeSettingsStore,
  flushSettingsSync,
  initSettingsStore,
  settingsSignal,
  updateSettings,
} from '../src/storage/settings-store';

function makeToken(overrides: Partial<Token> & { index: number; display: string }): Token {
  return {
    blockId: 0,
    sentenceId: 0,
    headingIndex: -1,
    raw: overrides.display,
    strippedDisplay: null,
    orpOffset: 0,
    orpLength: 1,
    continuation: null,
    linkUrl: null,
    footnoteId: null,
    parenContext: [],
    parenDepth: 0,
    complexityFactor: 1.0,
    flags: TokenFlag.None,
    ...overrides,
  };
}

function makeDoc(tokens: Token[]): NovaDocument {
  return {
    id: 'timing-test-doc',
    meta: {
      sourceType: 'markdown',
      title: 'Timing Test',
      createdAt: 1000,
    },
    blocks: [
      {
        id: 0,
        type: 'paragraph',
        inlines: [],
        startToken: 0,
        endToken: tokens.length,
      },
    ],
    headings: [],
    footnotes: {},
    tokens,
    sentenceStarts: [0],
    chunks2: [],
    chunks3: [],
  };
}

describe('migrateV1Settings', () => {
  it('recovers NaN or invalid targetWpmRampMinutes to 5 and preserves valid values', () => {
    expect(migrateV1Settings({ targetWpmRampMinutes: Number.NaN }).targetWpmRampMinutes).toBe(5);
    expect(migrateV1Settings({ targetWpmRampMinutes: 'invalid' }).targetWpmRampMinutes).toBe(5);
    expect(migrateV1Settings({ targetWpmRampMinutes: 0.2 }).targetWpmRampMinutes).toBe(5);
    expect(migrateV1Settings({ targetWpmRampMinutes: 3.5 }).targetWpmRampMinutes).toBe(3.5);
  });

  it('migrates theme/darkMode, preferredSurface/openInWindow, fontFamily, fontSize, and orpColor', () => {
    const migrated = migrateV1Settings({
      fontSize: 180,
      openInWindow: false,
      darkMode: true,
      fontFamily: 'Literata, Georgia, serif',
      orpColor: '#e63946',
      focusLineHeight: 99,
    });
    expect(migrated.rsvpFontSize).toBe(110);
    expect(migrated.preferredSurface).toBe('tab');
    expect(migrated.theme).toBe('dark');
    expect(migrated.fontFamily).toBe('literata');
    expect(migrated.customOrpColor).toBeNull();
    expect(migrated.focusLineHeight).toBe(60);

    const custom = migrateV1Settings({
      fontSize: 12,
      openInWindow: true,
      darkMode: false,
      fontFamily: 'JetBrains Mono, monospace',
      orpColor: '#ff00aa',
    });
    expect(custom.rsvpFontSize).toBe(24);
    expect(custom.preferredSurface).toBe('window');
    expect(custom.theme).toBe('light');
    expect(custom.fontFamily).toBe('mono');
    expect(custom.customOrpColor).toBe('#ff00aa');

    expect(migrateV1Settings({ fontFamily: 'Segoe UI, sans-serif' }).fontFamily).toBe('system');
    expect(migrateV1Settings({ fontFamily: 'Georgia, sans-serif' }).fontFamily).toBe('atkinson');
  });
});

describe('getTokenDelayMs & buildPrefixMsArrays', () => {
  const settings: NovaSettings = {
    ...DEFAULT_SETTINGS,
    wpm: 300, // baseDelay = 200ms
    adaptivePacing: true,
    adaptivePacingStrength: 1.0,
    longWordThreshold: 8,
    longWordExtraMs: 25,
    headingPauseMs: 150,
  };

  it('computes base and punctuation multipliers accurately', () => {
    const doc = makeDoc([
      makeToken({ index: 0, display: 'hello' }),
      makeToken({ index: 1, display: 'world,' }),
      makeToken({ index: 2, display: 'done.' }),
      makeToken({ index: 3, display: 'pause;' }),
      makeToken({ index: 4, display: 'note:' }),
      makeToken({ index: 5, display: '\u2014' }),
    ]);

    expect(getTokenDelayMs(doc, 0, settings, 300)).toBeCloseTo(200);
    expect(getTokenDelayMs(doc, 1, settings, 300)).toBeCloseTo(200 * settings.commaDelayMultiplier);
    expect(getTokenDelayMs(doc, 2, settings, 300)).toBeCloseTo(200 * settings.periodDelayMultiplier);
    expect(getTokenDelayMs(doc, 3, settings, 300)).toBeCloseTo(
      200 * settings.semicolonDelayMultiplier,
    );
    expect(getTokenDelayMs(doc, 4, settings, 300)).toBeCloseTo(200 * settings.colonDelayMultiplier);
    expect(getTokenDelayMs(doc, 5, settings, 300)).toBeCloseTo(200 * settings.commaDelayMultiplier);
  });

  it('applies BlockEnd, Bold/Italic, compound slashes, long words, long numbers, and heading pauses', () => {
    const doc = makeDoc([
      makeToken({
        index: 0,
        display: 'end',
        blockId: 0,
        flags: TokenFlag.BlockEnd,
      }),
      makeToken({
        index: 1,
        display: 'Title',
        blockId: 1,
        headingIndex: 0,
        flags: TokenFlag.HeadingWord | TokenFlag.BlockEnd,
      }),
      makeToken({
        index: 2,
        display: 'extraordinarily', // 15 chars -> (15 - 8) * 25 = 175ms extra
        blockId: 2,
        flags: TokenFlag.Bold,
      }),
      makeToken({
        index: 3,
        display: '123456', // 6 digits -> (6 - 4) * 30 = 60ms extra
        blockId: 2,
      }),
      makeToken({
        index: 4,
        display: 'in/out', // 1 slash -> multiplier 1.8 (6 chars <= threshold 8)
        blockId: 2,
      }),
    ]);

    // Token 0: BlockEnd before HeadingWord -> 200 * 2.5 + 150 = 650
    expect(getTokenDelayMs(doc, 0, settings, 300)).toBeCloseTo(650);
    // Token 1: HeadingWord + BlockEnd before next block -> 200 * 2.5 + 150 = 650
    expect(getTokenDelayMs(doc, 1, settings, 300)).toBeCloseTo(650);
    // Token 2: Bold (1.2) + 7 extra chars * 25 = 240 + 175 = 415
    expect(getTokenDelayMs(doc, 2, settings, 300)).toBeCloseTo(415);
    // Token 3: 6 digits -> 200 + 60 = 260
    expect(getTokenDelayMs(doc, 3, settings, 300)).toBeCloseTo(260);
    // Token 4: compound slash -> 200 * 1.8 = 360
    expect(getTokenDelayMs(doc, 4, settings, 300)).toBeCloseTo(360);
  });

  it('inherits terminal punctuation and BlockEnd from skipped citation runs', () => {
    const doc = makeDoc([
      makeToken({
        index: 0,
        display: 'hard',
        blockId: 0,
      }),
      makeToken({
        index: 1,
        display: '(Christiano,',
        blockId: 0,
        flags: TokenFlag.Citation,
      }),
      makeToken({
        index: 2,
        display: '2024).',
        blockId: 0,
        flags: TokenFlag.Citation | TokenFlag.BlockEnd,
      }),
      makeToken({
        index: 3,
        display: 'Next',
        blockId: 1,
      }),
    ]);

    const withCitationsSkipped: NovaSettings = { ...settings, skipCitations: true };
    // Token 0 inherits '.' and BlockEnd from skipped citation run -> max(period 2.0, paragraph 2.5) = 2.5 -> 500ms
    expect(getTokenDelayMs(doc, 0, withCitationsSkipped, 300)).toBeCloseTo(500);
    // Skipped citations themselves return 0ms
    expect(getTokenDelayMs(doc, 1, withCitationsSkipped, 300)).toBe(0);
    expect(getTokenDelayMs(doc, 2, withCitationsSkipped, 300)).toBe(0);

    // If token 0 uses strippedDisplay and already had a comma, it keeps comma (not overwritten by '.')
    const docWithComma = makeDoc([
      makeToken({
        index: 0,
        display: 'hard,[1]',
        strippedDisplay: 'hard,',
        blockId: 0,
      }),
      makeToken({
        index: 1,
        display: '(2024).',
        blockId: 0,
        flags: TokenFlag.Citation,
      }),
    ]);
    expect(getTokenDelayMs(docWithComma, 0, withCitationsSkipped, 300)).toBeCloseTo(
      200 * settings.commaDelayMultiplier,
    );
  });

  it('scales by adaptive complexityFactor and builds exact O(1) Float32Array prefix sums', () => {
    const doc = makeDoc([
      makeToken({ index: 0, display: 'the', complexityFactor: 0.88 }),
      makeToken({ index: 1, display: 'quantum', complexityFactor: 1.3 }),
      makeToken({ index: 2, display: 'state.', complexityFactor: 1.0 }),
    ]);

    const d0 = getTokenDelayMs(doc, 0, settings, 300);
    const d1 = getTokenDelayMs(doc, 1, settings, 300);
    const d2 = getTokenDelayMs(doc, 2, settings, 300);

    expect(d0).toBeCloseTo(200 * 0.88);
    expect(d1).toBeCloseTo(200 * 1.3);
    expect(d2).toBeCloseTo(200 * settings.periodDelayMultiplier);

    const prefix1 = buildPrefixMsArrays(doc, { ...settings, chunkSize: 1 }, 300);
    expect(prefix1).toBeInstanceOf(Float32Array);
    expect(prefix1.length).toBe(4);
    expect(prefix1[0]).toBe(0);
    expect(prefix1[1]).toBeCloseTo(d0, 2);
    expect(prefix1[2]).toBeCloseTo(d0 + d1, 2);
    expect(prefix1[3]).toBeCloseTo(d0 + d1 + d2, 2);

    const prefix2 = buildPrefixMsArrays(doc, { ...settings, chunkSize: 2 }, 300);
    expect(prefix2[3]).toBeCloseTo((d0 + d1 + d2) * 0.92, 1);

    const prefix3 = buildPrefixMsArrays(doc, { ...settings, chunkSize: 3 }, 300);
    expect(prefix3[3]).toBeCloseTo((d0 + d1 + d2) * 0.87, 1);
  });

  it('computes smooth logistic S-curve easing', () => {
    expect(logisticEase(0)).toBeCloseTo(0, 6);
    expect(logisticEase(0.5)).toBeCloseTo(0.5, 6);
    expect(logisticEase(1)).toBeCloseTo(1, 6);
    expect(logisticEase(0.25)).toBeLessThan(0.25);
    expect(logisticEase(0.75)).toBeGreaterThan(0.75);
  });
});

describe('settings-store debounce and migration', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await chrome.storage.sync.clear();
  });

  afterEach(() => {
    disposeSettingsStore();
    vi.useRealTimers();
  });

  it('loads legacy rsvpSettings on init and debounces chrome.storage.sync writes by 500ms', async () => {
    await chrome.storage.sync.set({
      rsvpSettings: {
        wpm: 420,
        targetWpmRampMinutes: Number.NaN,
        darkMode: true,
      },
    });

    const loaded = await initSettingsStore();
    expect(loaded.wpm).toBe(420);
    expect(loaded.targetWpmRampMinutes).toBe(5);
    expect(loaded.theme).toBe('dark');

    const setSpy = vi.spyOn(chrome.storage.sync, 'set');
    updateSettings({ wpm: 430 });
    updateSettings({ wpm: 440 });
    updateSettings({ wpm: 450 });

    // Signal updates immediately, sync storage not written yet
    expect(settingsSignal.value.wpm).toBe(450);
    expect(setSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(499);
    expect(setSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        novaSettings: expect.objectContaining({ wpm: 450 }),
        rsvpSettings: expect.objectContaining({ wpm: 450 }),
      }),
    );

    await flushSettingsSync();
    setSpy.mockRestore();
  });
});
