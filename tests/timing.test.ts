import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPrefixMsArrays, getTokenDelayMs, logisticEase } from '../src/engine/timing';
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  migrateV1Settings,
  type NovaSettings,
  type SettingsStep,
} from '../src/shared/settings';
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

  it('migrates a v2-shaped stored object cleanly and keeps new and unknown keys across a round trip', () => {
    // As stored by 2.5: no settingsVersion, none of the newer keys
    const { settingsVersion, lastPacedMode, bionicStrength, longWordLetterPct, longWordMaxPct, ...v2Defaults } =
      DEFAULT_SETTINGS;
    void [settingsVersion, lastPacedMode, bionicStrength, longWordLetterPct, longWordMaxPct];
    const stored = { ...v2Defaults, wpm: 420, skipCitations: true, proseFontSize: 21, keyPause: 'p' };

    const migrated = migrateV1Settings(stored);
    // The v2 key settings are consumed (they live in the keymap now)
    expect(migrated).toEqual({ ...DEFAULT_SETTINGS, wpm: 420, skipCitations: true, proseFontSize: 21 });
    expect(migrated.settingsVersion).toBe(SETTINGS_VERSION);

    // New keys are validated, kept, and stable through store -> load
    const changed = { ...migrated, bionicStrength: 55, lastPacedMode: 'rsvp', longWordLetterPct: 4, longWordMaxPct: 30 };
    const again = migrateV1Settings(JSON.parse(JSON.stringify(changed)));
    expect(again).toEqual(changed);
    expect(migrateV1Settings({ bionicStrength: 5 }).bionicStrength).toBe(20);
    expect(migrateV1Settings({ bionicStrength: 95 }).bionicStrength).toBe(70);
    expect(migrateV1Settings({ lastPacedMode: 'prose' }).lastPacedMode).toBe('guided');

    // Keys from a newer build pass through; v1 keys are consumed
    const future = migrateV1Settings({ ...stored, someFutureSetting: { a: 1 }, darkMode: true, settingsVersion: 99 });
    expect((future as unknown as Record<string, unknown>).someFutureSetting).toEqual({ a: 1 });
    expect('darkMode' in future).toBe(false);
    expect(future.settingsVersion).toBe(99);
  });

  it('applies a changed default once, and only where the old default is still stored', () => {
    const steps: SettingsStep[] = [{ version: 5, key: 'wpm', from: 310, to: 330 }];
    // Old default still stored (or never stored): moves to the new default
    expect(migrateV1Settings({ wpm: 310 }, steps).wpm).toBe(330);
    expect(migrateV1Settings({}, steps).wpm).toBe(330);
    // A value the user chose stays
    expect(migrateV1Settings({ wpm: 400 }, steps).wpm).toBe(400);
    // Already stepped: choosing the old default again afterwards is respected
    const stepped = migrateV1Settings({ wpm: 310 }, steps);
    expect(stepped.settingsVersion).toBe(5);
    expect(migrateV1Settings({ ...stepped, wpm: 310 }, steps).wpm).toBe(310);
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
    expect(migrateV1Settings({ fontFamily: 'Georgia, sans-serif' }).fontFamily).toBe('atkinson-next');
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
    // Token 2: Bold (1.2) + 7 extra chars * 25 = 240 + 175 = 415,
    // plus 7 letters * 2.5% of the 200ms base = 35
    expect(getTokenDelayMs(doc, 2, settings, 300)).toBeCloseTo(450);
    // Token 3: 6 digits -> 200 + 60 = 260
    expect(getTokenDelayMs(doc, 3, settings, 300)).toBeCloseTo(260);
    // Token 4: compound slash -> 200 * 1.8 = 360
    expect(getTokenDelayMs(doc, 4, settings, 300)).toBeCloseTo(360);
  });

  it('pauses at real sentence ends behind quotes/brackets, not at abbreviations', () => {
    const cases: Array<[string, number]> = [
      ['world.\u201D', settings.periodDelayMultiplier],
      ['2016).', settings.periodDelayMultiplier],
      ['(really?)', settings.periodDelayMultiplier],
      ['done!\u2019', settings.periodDelayMultiplier],
      ['e.g.', 1],
      ['al.', 1],
      ['Fig.', 1],
      ['U.S.', 1],
      ['e.g.,', settings.commaDelayMultiplier],
      ['said,\u201D', settings.commaDelayMultiplier],
      ['(first);', settings.semicolonDelayMultiplier],
      ['follows:', settings.colonDelayMultiplier],
      ['plain)', 1],
    ];
    for (const [display, multiplier] of cases) {
      const doc = makeDoc([makeToken({ index: 0, display }), makeToken({ index: 1, display: 'next' })]);
      expect(getTokenDelayMs(doc, 0, settings, 300), display).toBeCloseTo(200 * multiplier);
    }
    // A thousands comma is not a clause break
    const number = makeDoc([makeToken({ index: 0, display: '10,' }), makeToken({ index: 1, display: '000' })]);
    expect(getTokenDelayMs(number, 0, settings, 300)).toBeCloseTo(200);
  });

  it('slows long words by a share of the base interval per letter, capped, on top of adaptive pacing', () => {
    const plain: NovaSettings = { ...settings, longWordExtraMs: 0 };
    const doc = makeDoc([
      makeToken({ index: 0, display: 'adaptive' }), // 8 letters: at the threshold
      makeToken({ index: 1, display: 'conditions' }), // 10 -> +5%
      makeToken({ index: 2, display: '(reinforcement' }), // 13 letters, bracket not counted -> +12.5%
      makeToken({ index: 3, display: 'counterrevolutionaries' }), // 22 -> capped at +20%
      makeToken({ index: 4, display: 'conditions', complexityFactor: 1.5 }),
      makeToken({ index: 5, display: 'f(x)=x\u00B2+2x+12345', flags: TokenFlag.Math }),
    ]);
    expect(getTokenDelayMs(doc, 0, plain, 300)).toBeCloseTo(200);
    expect(getTokenDelayMs(doc, 1, plain, 300)).toBeCloseTo(210);
    expect(getTokenDelayMs(doc, 2, plain, 300)).toBeCloseTo(225);
    expect(getTokenDelayMs(doc, 3, plain, 300)).toBeCloseTo(240);
    // Adaptive pacing scales the word (300); the long-word share is added, not scaled
    expect(getTokenDelayMs(doc, 4, plain, 300)).toBeCloseTo(310);
    // Formulas have their own pacing
    const mathOff = getTokenDelayMs(doc, 5, { ...plain, longWordLetterPct: 0 }, 300);
    expect(getTokenDelayMs(doc, 5, plain, 300)).toBeCloseTo(mathOff);

    expect(getTokenDelayMs(doc, 3, { ...plain, longWordLetterPct: 0 }, 300)).toBeCloseTo(200);
    expect(getTokenDelayMs(doc, 3, { ...plain, longWordLetterPct: 5, longWordMaxPct: 50 }, 300)).toBeCloseTo(300);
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

    // The legacy settings were stored under the v3 key on load
    expect((await chrome.storage.sync.get('novaSettingsV3')).novaSettingsV3).toMatchObject({ wpm: 420, theme: 'dark' });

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
        novaSettingsV3: expect.objectContaining({ wpm: 450 }),
      }),
    );

    await flushSettingsSync();
    setSpy.mockRestore();
  });
});
