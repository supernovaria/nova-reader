import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIONS } from '../src/shared/actions';
import { STORAGE_KEYS } from '../src/shared/constants';
import {
  DEFAULT_SETTINGS,
  SETTING_DESCRIPTORS,
  SETTING_GROUPS,
  searchSettings,
  validateSettings,
} from '../src/shared/setting-descriptors';
import { FONT_CHOICES, FONT_STACK_MAP, resolveTheme, type NovaSettings } from '../src/shared/settings';
import {
  disposeSettingsStore,
  flushSettingsSync,
  initSettingsStore,
  keymapSignal,
  readStoredSettings,
  setActionKeys,
  setKeymap,
  settingsSignal,
  updateSettings,
} from '../src/storage/settings-store';

/** What 2.5.0 wrote to chrome.storage.sync (under both novaSettings and rsvpSettings) */
const V25_STORED: Record<string, unknown> = {
  wpm: 340, wpmStep: 10, targetWpm: 0, targetWpmRampMinutes: 5,
  commaDelayMultiplier: 1.5, periodDelayMultiplier: 2, semicolonDelayMultiplier: 2, colonDelayMultiplier: 1.5,
  paragraphDelayMultiplier: 2.5, emphasisDelayMultiplier: 1.2, headingDelayMultiplier: 1.3, headingPauseMs: 150,
  longWordExtraMs: 0, longWordThreshold: 8,
  rampUpWords: 5, rampUpStartFraction: 0.5, resumeQuickMs: 1000, resumeQuickFraction: 0.8,
  resumeMediumMs: 2000, resumeMediumFraction: 0.65,
  defaultMode: 'guided', preferredSurface: 'overlay', chunkSize: 1, adaptivePacing: true,
  adaptivePacingStrength: 1, skipCitations: true, progressMainBodyOnly: true, citationMarker: 'quiet',
  showProseOnPause: true, spotlightDimming: true, bionicMode: false, showSentenceHighlight: true,
  autoPauseOnBlur: true, figurePolicy: 'pause-card', codePolicy: 'pause-card', tablePolicy: 'pause-card',
  theme: 'sepia', fontFamily: 'atkinson', rsvpFontSize: 52, proseFontSize: 20, proseMeasureCh: 68,
  proseLineHeight: 1.68, customOrpColor: null, focusLineWidth: 2, focusLineHeight: 18,
  contextOpacity: 0.18, contextWords: 12, ttsEnabled: false, ttsVoiceURI: null, ttsRate: 1,
  windowWidth: 880, windowHeight: 620,
  keyPause: ' ', keySlower: 'a', keyFaster: 'd', keyWordBack: 'ArrowLeft', keyWordForward: 'ArrowRight',
  keyParagraphBack: 'p', keyParagraphForward: 'ArrowDown', keyRewindSentence: 'r', keyToggleMode: 'm',
  keyBookmark: 'J', keyToggleTts: 'v', keyToggleTargetRamp: 'w', keyToggleCitations: 'c',
};

function bytes(key: string, value: unknown): number {
  // chrome.storage.sync counts the key plus the JSON of the value
  return new TextEncoder().encode(key + JSON.stringify(value)).length;
}

describe('setting descriptors', () => {
  it('describe every setting exactly once, in a known group, with a valid default', () => {
    const keys = SETTING_DESCRIPTORS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
    const groups = new Set(SETTING_GROUPS.map((g) => g.id));
    for (const d of SETTING_DESCRIPTORS) {
      expect(groups.has(d.group), d.key).toBe(true);
      expect(d.label.length, d.key).toBeGreaterThan(0);
    }
    // Defaults survive their own validation, and validation is idempotent
    expect(validateSettings({ ...DEFAULT_SETTINGS })).toEqual(DEFAULT_SETTINGS);
    expect(validateSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('offer exactly the fonts that have a stack', () => {
    const font = SETTING_DESCRIPTORS.find((d) => d.key === 'fontFamily')!;
    const ids = font.control.type === 'select' ? font.control.options.map((o) => o.value) : [];
    expect([...ids].sort()).toEqual(Object.keys(FONT_STACK_MAP).sort());
    expect(FONT_CHOICES.map((f) => f.id).sort()).toEqual(Object.keys(FONT_STACK_MAP).sort());
  });

  it('clamp numbers, reject unknown choices and round integers', () => {
    const s = validateSettings({
      wpm: 99999, bionicStrength: 5, rsvpPivotOffset: 1.6, blinkNudgeLengthMs: 50, resumeEaseStrength: 'extreme', fontFamily: 'comic',
      lineFocusStyle: 'wave', pageTint: 'javascript:alert(1)', customThemeBg: '#123', theme: 'custom',
      blinkNudgeIntervalSec: 3, restNudgeIntervalMin: 500, rsvpCueOpacity: 0.9, rsvpHeadingWeight: 'black',
    });
    expect(s.wpm).toBe(1500);
    expect(s.bionicStrength).toBe(20);
    expect(s.rsvpPivotOffset).toBe(2);
    expect(s.blinkNudgeLengthMs).toBe(200);
    expect(s.resumeEaseStrength).toBe('normal');
    expect(s.fontFamily).toBe('atkinson-next');
    expect(s.lineFocusStyle).toBe('bar');
    expect(s.pageTint).toBe('none');
    expect(s.customThemeBg).toBe('#123');
    expect(s.theme).toBe('custom');
    expect(s.blinkNudgeIntervalSec).toBe(10);
    expect(s.restNudgeIntervalMin).toBe(120);
    expect(s.rsvpCueOpacity).toBe(0.6);
    expect(s.rsvpHeadingWeight).toBe('bold');
  });

  it('blink cue style defaults to fade, keeps flash, and rejects unknown values', () => {
    expect(DEFAULT_SETTINGS.blinkNudgeStyle).toBe('fade');
    expect(validateSettings({ settingsVersion: 4 }).blinkNudgeStyle).toBe('fade');
    expect(validateSettings({ blinkNudgeStyle: 'flash' }).blinkNudgeStyle).toBe('flash');
    expect(validateSettings({ blinkNudgeStyle: 'strobe' }).blinkNudgeStyle).toBe('fade');
  });

  it('migrate font ids by exact match before the v1 font-stack patterns', () => {
    expect(validateSettings({ fontFamily: 'atkinson' }).fontFamily).toBe('atkinson-next');
    expect(validateSettings({ fontFamily: 'inter' }).fontFamily).toBe('inter');
    expect(validateSettings({ fontFamily: 'source-serif' }).fontFamily).toBe('source-serif');
    expect(validateSettings({ fontFamily: 'literata' }).fontFamily).toBe('literata');
    expect(validateSettings({ fontFamily: 'Segoe UI, sans-serif' }).fontFamily).toBe('system');
    expect(validateSettings({ rsvpFontFamily: 'mono' }).rsvpFontFamily).toBe('mono');
    expect(validateSettings({ rsvpFontFamily: 'atkinson' }).rsvpFontFamily).toBe('same');
  });

  it('search labels, descriptions, keywords and group names; hidden settings never match', () => {
    expect(searchSettings('bionic').map((d) => d.key)).toEqual(
      expect.arrayContaining(['bionicMode', 'bionicStrength', 'bionicEveryNth', 'bionicRestOpacity']),
    );
    expect(searchSettings('blink').map((d) => d.key)).toContain('blinkNudge');
    expect(searchSettings('read aloud').map((d) => d.key)).toContain('ttsRate');
    expect(searchSettings('').some((d) => d.key === 'lastPacedMode' || d.key === 'settingsVersion')).toBe(false);
    expect(searchSettings('zzzz')).toEqual([]);
  });

  it('say honestly what bionic bolding does', () => {
    const info = SETTING_DESCRIPTORS.find((d) => d.key === 'bionicMode')?.info ?? '';
    expect(info).toMatch(/no gain|no benefit/i);
    expect(info).toMatch(/preference/i);
  });

  it('resolve a custom theme to the nearest built-in one', () => {
    expect(resolveTheme('custom', false, '#101010')).toBe('dark');
    expect(resolveTheme('custom', true, '#f4efe6')).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });
});

describe('v2 -> v3 migration', () => {
  it('keeps the chosen values, renames the font, and turns rebound keys into keymap overrides', () => {
    const loaded = readStoredSettings({ novaSettings: V25_STORED, rsvpSettings: V25_STORED });
    expect(loaded.migrated).toBe(true);
    expect(loaded.settings).toEqual({
      ...DEFAULT_SETTINGS,
      wpm: 340, defaultMode: 'guided', skipCitations: true, theme: 'sepia', fontFamily: 'atkinson-next',
      rsvpFontSize: 52, proseFontSize: 20, proseMeasureCh: 68,
      // The 3.6 resume values are merged into resumeEaseStrength (normal here) and left in
      // place for older synced builds
      ...({ resumeQuickMs: 1000, resumeQuickFraction: 0.8, resumeMediumMs: 2000, resumeMediumFraction: 0.65 } as object),
    } as NovaSettings);
    for (const key of Object.keys(loaded.settings)) expect(key.startsWith('key'), key).toBe(key === 'keyFeedback');

    // Only the three rebound keys give overrides; alternates that were hard-coded in v2 stay
    expect(loaded.keymap).toEqual({
      'speed.slower': ['a', ','],
      'nav.paragraphBack': ['p'],
      'reader.paragraphBack': ['p', 'Shift+ArrowUp'],
      'bookmark.sentence': ['j'],
    });
  });

  it('prefers v3 settings once they exist, whatever a v2 install writes to the old keys', () => {
    const v3 = { ...DEFAULT_SETTINGS, wpm: 400, blinkNudge: false };
    const loaded = readStoredSettings({
      novaSettingsV3: v3,
      novaKeymap: { v: 1, overrides: { 'speed.faster': ['f'], 'ui.close': ['q'], bogus: ['x'] } },
      novaSettings: { ...V25_STORED, wpm: 200 },
    });
    expect(loaded.migrated).toBe(false);
    expect(loaded.settings.wpm).toBe(400);
    expect(loaded.settings.blinkNudge).toBe(false);
    // Unknown actions and fixed ones are dropped
    expect(loaded.keymap).toEqual({ 'speed.faster': ['f'] });
  });

  it('stays well inside the sync quota of 8,192 bytes per item', () => {
    expect(bytes(STORAGE_KEYS.settings, DEFAULT_SETTINGS)).toBeLessThan(6000);
    // Worst case: every action rebound to four long chords
    const worst: Record<string, string[]> = {};
    for (const a of ACTIONS) worst[a.id] = ['Mod+Alt+Shift+ArrowRight', 'Mod+Alt+Shift+ArrowLeft', 'Mod+Alt+Shift+Backspace', 'Mod+Alt+Shift+F12'];
    expect(bytes(STORAGE_KEYS.keymap, { v: 1, overrides: worst })).toBeLessThan(8192);
  });
});

describe('settings store (v3)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await chrome.storage.sync.clear();
  });

  afterEach(() => {
    disposeSettingsStore();
    vi.useRealTimers();
  });

  it('migrates once, writes only the v3 keys, and never touches the v2 keys again', async () => {
    await chrome.storage.sync.set({ novaSettings: V25_STORED, rsvpSettings: V25_STORED });
    const setSpy = vi.spyOn(chrome.storage.sync, 'set');

    await initSettingsStore();
    expect(settingsSignal.value.wpm).toBe(340);
    expect(keymapSignal.value['speed.slower']).toEqual(['a', ',']);

    updateSettings({ wpm: 360 });
    setActionKeys('speed.faster', ['f', '/']);
    await vi.advanceTimersByTimeAsync(500);
    setKeymap({});
    await flushSettingsSync();

    expect(setSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const [items] of setSpy.mock.calls) {
      for (const key of Object.keys(items as object)) {
        expect([STORAGE_KEYS.settings, STORAGE_KEYS.keymap]).toContain(key);
      }
    }
    const stored = await chrome.storage.sync.get(null);
    expect(stored.novaSettings).toEqual(V25_STORED);
    expect(stored.rsvpSettings).toEqual(V25_STORED);
    expect((stored.novaSettingsV3 as NovaSettings).wpm).toBe(360);
    expect(stored.novaKeymap).toEqual({ v: 1, overrides: {} });
    setSpy.mockRestore();

    // A second start reads the v3 keys: the old ones no longer matter
    disposeSettingsStore();
    await chrome.storage.sync.set({ novaSettings: { ...V25_STORED, wpm: 111 } });
    await initSettingsStore();
    expect(settingsSignal.value.wpm).toBe(360);
  });
});
