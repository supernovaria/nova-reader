/**
 * One descriptor per setting: the single source for defaults, validation, the
 * advanced settings view and settings search. A new setting needs an entry here
 * (and its field on NovaSettings); nothing else.
 */
import { BLINK_LENGTH_DEFAULT_MS, blinkLengthFromLegacy } from './blink';
import { RESUME_EASE_DEFAULT, resumeEaseFromLegacy } from './resume-ease';
import type { NovaSettings } from './settings';

/** The build a settings view runs in (matches Platform['kind'] in src/platform) */
export type PlatformKind = 'extension' | 'web';

export type SettingGroupId =
  | 'speed'
  | 'pacing'
  | 'rsvp'
  | 'reader'
  | 'text'
  | 'appearance'
  | 'content'
  | 'feedback'
  | 'audio'
  | 'window';

export const SETTING_GROUPS: readonly { id: SettingGroupId; label: string }[] = [
  { id: 'speed', label: 'Speed' },
  { id: 'pacing', label: 'Pacing' },
  { id: 'rsvp', label: 'RSVP' },
  { id: 'reader', label: 'Reader' },
  { id: 'text', label: 'Text' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'content', label: 'Content' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'audio', label: 'Read aloud' },
  { id: 'window', label: 'Opening and window' },
];

export interface SettingOption {
  value: string | number;
  label: string;
}

export type SettingControl =
  | { type: 'toggle' }
  | { type: 'slider' | 'number'; min: number; max: number; step: number; unit?: string; integer?: boolean }
  | { type: 'select' | 'segmented'; options: readonly SettingOption[] }
  /** nullable: null is allowed; noneValue: a keyword that means "no colour" */
  | { type: 'color'; nullable?: boolean; noneValue?: string }
  | { type: 'voice' }
  /** Any subset of the options; the value is an array */
  | { type: 'multi'; options: readonly SettingOption[] }
  /** Not shown in the settings views; needs `validate` */
  | { type: 'hidden' };

export interface SettingDescriptor<K extends keyof NovaSettings = keyof NovaSettings> {
  key: K;
  label: string;
  description?: string;
  /** Longer explanation shown behind an (i) control */
  info?: string;
  group: SettingGroupId;
  control: SettingControl;
  default: NovaSettings[K];
  keywords?: readonly string[];
  /** Part of the simple panel */
  simple?: boolean;
  /**
   * Only these builds show the setting (absent: all). Filtered out (hidden, not
   * disabled) by the settings views, their search and the simple panel; the value is
   * still validated and kept everywhere, so a synced value survives.
   */
  platforms?: readonly PlatformKind[];
  enabledWhen?: (s: NovaSettings) => boolean;
  /** Value for stored settings that have no valid value under `key` (old key / old value) */
  legacy?: (raw: Record<string, unknown>) => unknown;
  /** Custom validation; returns undefined when the value is not acceptable */
  validate?: (value: unknown) => NovaSettings[K] | undefined;
}

/**
 * Version of the stored settings shape. Stored settings without one count as 0.
 * Bump it when adding a step to SETTINGS_STEPS.
 */
export const SETTINGS_VERSION = 5;

/**
 * One-time change for existing installs, applied once when the stored settings are
 * older than `version`:
 * - `from` / `to`: a changed default; only if the value still equals the old default
 *   (so a value the user chose is left alone).
 * - `derive`: a new key computed from old stored keys (a merge of several settings);
 *   only when the new key was never stored and `derive` returns a value. The old keys
 *   are not removed: they pass through for older builds synced to the same storage.
 */
export type SettingsStep =
  | { version: number; key: keyof NovaSettings; from: unknown; to: unknown }
  | {
      version: number;
      key: keyof NovaSettings;
      derive: (raw: Record<string, unknown>, storedVersion: number) => unknown;
    };

export const SETTINGS_STEPS: readonly SettingsStep[] = [
  // 3.0 (v4) raised the three blink fades from 150 / 300 / 150 to 250 / 400 / 250 (19D);
  // folded into the v5 blink length step below, which treats a pre-v4 old default as 3.0's.
  // 3.7 (v5): the blink fades and the resume / back-step values became one setting each
  // (U9); a customised install gets the nearest new value.
  { version: 5, key: 'blinkNudgeLengthMs', derive: blinkLengthFromLegacy },
  { version: 5, key: 'resumeEaseStrength', derive: (raw) => resumeEaseFromLegacy(raw) },
];

/** The 13 single-key settings of v2; they live in the keymap now (see keymap.ts) */
export const LEGACY_KEY_FIELDS = [
  'keyPause',
  'keySlower',
  'keyFaster',
  'keyWordBack',
  'keyWordForward',
  'keyParagraphBack',
  'keyParagraphForward',
  'keyRewindSentence',
  'keyToggleMode',
  'keyBookmark',
  'keyToggleTts',
  'keyToggleTargetRamp',
  'keyToggleCitations',
] as const;

/** Old keys that migrate into a current key; dropped once read so they can't re-apply */
// contextOpacity / contextWords: never used by any build, dropped in 3.0
const CONSUMED_KEYS: readonly string[] = ['darkMode', 'fontSize', 'orpColor', 'openInWindow', 'contextOpacity', 'contextWords', ...LEGACY_KEY_FIELDS];

const VALID_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const FONT_OPTIONS: readonly SettingOption[] = [
  { value: 'atkinson-next', label: 'Atkinson Hyperlegible Next' },
  { value: 'source-serif', label: 'Source Serif 4' },
  { value: 'inter', label: 'Inter' },
  { value: 'literata', label: 'Literata' },
  { value: 'system', label: 'System' },
  { value: 'mono', label: 'JetBrains Mono' },
];

const MODE_OPTIONS: readonly SettingOption[] = [
  { value: 'rsvp', label: 'RSVP' },
  { value: 'guided', label: 'Guided' },
  { value: 'split', label: 'Split' },
  { value: 'prose', label: 'Reader' },
];

const MEDIA_OPTIONS: readonly SettingOption[] = [
  { value: 'pause-card', label: 'Pause and show' },
  { value: 'brief-prose', label: 'Show briefly' },
  { value: 'skip', label: 'Skip' },
];

function legacyFontFamily(raw: Record<string, unknown>): unknown {
  if (typeof raw.fontFamily !== 'string') return undefined;
  const ff = raw.fontFamily.trim();
  // Exact ids first: the patterns below would turn "inter" into "system"
  if (ff === 'atkinson') return 'atkinson-next';
  if (FONT_OPTIONS.some((o) => o.value === ff)) return ff;
  // v1 stored whole font stacks
  if (/literata|georgia|serif/i.test(ff) && !/sans-serif/i.test(ff)) return 'literata';
  if (/mono|consolas/i.test(ff)) return 'mono';
  if (/segoe|system-ui|inter|^system$/i.test(ff)) return 'system';
  return 'atkinson-next';
}

function multiplier(
  key: keyof NovaSettings,
  label: string,
  def: number,
  max: number,
  description?: string,
): SettingDescriptor {
  return {
    key,
    label,
    description,
    group: 'pacing',
    control: { type: 'slider', min: 0.5, max, step: 0.1, unit: '×' },
    default: def,
    keywords: ['pause', 'delay', 'timing'],
  };
}

function toggle(
  key: keyof NovaSettings,
  label: string,
  group: SettingGroupId,
  def: boolean,
  extra: Partial<SettingDescriptor> = {},
): SettingDescriptor {
  return { key, label, group, control: { type: 'toggle' }, default: def, ...extra };
}

function num(
  key: keyof NovaSettings,
  label: string,
  group: SettingGroupId,
  def: number,
  min: number,
  max: number,
  step: number,
  extra: Partial<SettingDescriptor> & { unit?: string; integer?: boolean; number?: boolean } = {},
): SettingDescriptor {
  const { unit, integer, number, ...rest } = extra;
  return {
    key,
    label,
    group,
    control: { type: number ? 'number' : 'slider', min, max, step, unit, integer },
    default: def,
    ...rest,
  };
}

const BIONIC_INFO =
  'Bolds the start of each word. The idea is that the bold letters guide where your eyes ' +
  'land, so the rest of the word is filled in at a glance. Studies so far have found no gain ' +
  'in reading speed or comprehension, so treat it as a matter of preference.';

export const SETTING_DESCRIPTORS: readonly SettingDescriptor[] = [
  {
    key: 'settingsVersion',
    label: 'Settings version',
    group: 'window',
    control: { type: 'hidden' },
    default: SETTINGS_VERSION,
    // Handled by validateSettings (steps), never taken from here
    validate: () => undefined,
  },

  // ---- Speed ---------------------------------------------------------------
  num('wpm', 'Speed', 'speed', 310, 50, 1500, 10, { unit: 'wpm', simple: true, keywords: ['words per minute'] }),
  num('wpmStep', 'Speed step', 'speed', 10, 1, 100, 1, {
    unit: 'wpm',
    number: true,
    description: 'How much the slower / faster keys change the speed.',
  }),
  num('targetWpm', 'Target speed', 'speed', 0, 0, 1500, 10, {
    unit: 'wpm',
    description: 'Speed the ramp works towards; 0 turns the ramp off.',
    keywords: ['ramp'],
  }),
  {
    key: 'targetWpmRampMinutes',
    label: 'Ramp duration',
    description: 'Minutes to go from the current speed to the target speed.',
    group: 'speed',
    control: { type: 'number', min: 0.5, max: 120, step: 0.5, unit: 'min' },
    default: 5,
    // Anything unusable falls back to 5 (not clamped): a ramp of ~0 would jump straight to target
    validate: (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0.5 ? n : 5;
    },
  },

  // ---- Pacing --------------------------------------------------------------
  multiplier('commaDelayMultiplier', 'Comma pause', 1.5, 5),
  multiplier('periodDelayMultiplier', 'Sentence pause', 2.0, 6),
  multiplier('semicolonDelayMultiplier', 'Semicolon pause', 2.0, 6),
  multiplier('colonDelayMultiplier', 'Colon pause', 1.5, 6),
  multiplier('paragraphDelayMultiplier', 'Paragraph pause', 2.5, 8),
  multiplier('emphasisDelayMultiplier', 'Bold / italic words', 1.2, 4),
  multiplier('headingDelayMultiplier', 'Heading words', 1.3, 4),
  num('headingPauseMs', 'Pause around headings', 'pacing', 150, 0, 2000, 10, { unit: 'ms' }),
  num('longWordThreshold', 'Long word from', 'pacing', 8, 3, 25, 1, {
    unit: 'letters',
    integer: false,
    description: 'Words longer than this are shown a little longer.',
  }),
  num('longWordLetterPct', 'Long word slowdown', 'pacing', 2.5, 0, 10, 0.5, {
    unit: '% per letter',
    description: 'Extra time per letter beyond the threshold.',
  }),
  num('longWordMaxPct', 'Long word slowdown limit', 'pacing', 20, 0, 100, 5, { unit: '%' }),
  num('longWordExtraMs', 'Long word extra time', 'pacing', 0, 0, 200, 1, {
    unit: 'ms per letter',
    description: 'A fixed amount per letter, on top of the percentage.',
  }),
  toggle('adaptivePacing', 'Adaptive pacing', 'pacing', true, {
    description: 'Slows down for complex words and speeds up for simple ones.',
  }),
  num('adaptivePacingStrength', 'Adaptive pacing strength', 'pacing', 1.0, 0, 2, 0.1, {
    enabledWhen: (s) => s.adaptivePacing,
  }),
  num('rampUpWords', 'Ramp-up words', 'pacing', 5, 0, 30, 1, {
    description: 'Words over which the speed builds up after starting.',
    keywords: ['resume', 'start'],
  }),
  num('rampUpStartFraction', 'Ramp-up start speed', 'pacing', 0.5, 0.1, 1, 0.05),
  {
    key: 'resumeEaseStrength',
    label: 'Ease in after a pause',
    description: 'After you pause, reading picks up a little slower and, with Step back on, a word or two earlier. Stronger eases in more.',
    info:
      'Light: 90 % speed after a pause of up to 1 s, 80 % up to 2 s; steps back 1 word after 5 s. ' +
      'Normal: 80 % / 65 %; steps back 2 words after 3 s. ' +
      'Strong: 70 % / 50 %; steps back 3 words after 2 s. ' +
      'Longer pauses start at the ramp-up start speed. Off: full speed, same word.',
    group: 'pacing',
    control: {
      type: 'segmented',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'light', label: 'Light' },
        { value: 'normal', label: 'Normal' },
        { value: 'strong', label: 'Strong' },
      ],
    },
    default: RESUME_EASE_DEFAULT,
    keywords: [
      'resume', 'ease', 'pause', 'start speed', 'short pause', 'medium pause',
      'back-step', 'backstep', 'step back', 'rewind', 'words to step back',
    ],
  },
  toggle('backStepOnResume', 'Step back on resume', 'pacing', true, {
    description: 'After a longer pause, start a word or two earlier (how far: Ease in after a pause).',
    keywords: ['rewind', 'resume', 'back-step', 'backstep'],
    enabledWhen: (s) => s.resumeEaseStrength !== 'off',
  }),
  toggle('blinkNudge', 'Blink nudge', 'pacing', true, {
    description: 'Now and then, at a sentence end, reading pauses for a moment as a cue to blink.',
    keywords: ['break', 'eyes', 'fatigue'],
  }),
  {
    key: 'blinkNudgeStyle',
    label: 'Blink cue',
    description: 'Fade: the word fades out and back. Flash: the reading area briefly lightens. Inverted: it briefly flips to the opposite of your theme (dark on light themes, light on dark ones).',
    group: 'pacing',
    control: {
      type: 'segmented',
      options: [
        { value: 'fade', label: 'Fade' },
        { value: 'flash', label: 'Flash' },
        { value: 'flash-invert', label: 'Inverted' },
      ],
    },
    default: 'fade',
    keywords: ['blink', 'eyes', 'flash', 'fade', 'invert', 'inverted', 'opposite'],
    enabledWhen: (s) => s.blinkNudge,
  },
  num('blinkNudgeIntervalSec', 'Blink nudge every', 'pacing', 25, 10, 120, 5, {
    unit: 's',
    description: 'How often a blink comes (at the next sentence end).',
    keywords: ['blink', 'interval', 'how often'],
    enabledWhen: (s) => s.blinkNudge,
  }),
  num('blinkNudgeLengthMs', 'Blink length', 'pacing', BLINK_LENGTH_DEFAULT_MS, 200, 3000, 50, {
    unit: 'ms',
    integer: true,
    description: 'How long one blink takes: the word fades out, stays faded and fades back in (Fade cue).',
    keywords: ['blink', 'fade', 'fade out', 'fade in', 'hold', 'duration', 'eyes'],
    enabledWhen: (s) => s.blinkNudge && s.blinkNudgeStyle === 'fade',
  }),
  toggle('restNudge', 'Rest reminder', 'pacing', true, {
    description: 'Suggests looking into the distance at a paragraph end. Hold Space to skip.',
    keywords: ['break', 'eyes', '20-20-20'],
  }),
  num('restNudgeIntervalMin', 'Rest reminder every', 'pacing', 20, 5, 120, 5, {
    unit: 'min',
    enabledWhen: (s) => s.restNudge,
  }),
  num('restNudgeHoldToSkipMs', 'Hold Space to skip for', 'pacing', 5000, 1000, 10000, 500, {
    unit: 'ms',
    enabledWhen: (s) => s.restNudge,
  }),
  toggle('autoPauseOnBlur', 'Pause when the window loses focus', 'pacing', true),

  // ---- RSVP ----------------------------------------------------------------
  num('rsvpFontSize', 'RSVP text size', 'rsvp', 48, 24, 110, 2, {
    unit: 'px',
    legacy: (raw) => raw.fontSize,
  }),
  {
    key: 'rsvpFontFamily',
    label: 'RSVP font',
    group: 'rsvp',
    control: { type: 'select', options: [{ value: 'same', label: 'Same as text' }, ...FONT_OPTIONS] },
    default: 'same',
    keywords: ['typeface'],
  },
  {
    key: 'chunkSize',
    label: 'Words per step',
    group: 'rsvp',
    control: {
      type: 'segmented',
      options: [
        { value: 1, label: '1' },
        { value: 2, label: '2' },
        { value: 3, label: '3' },
      ],
    },
    default: 1,
    keywords: ['chunk', 'phrase'],
  },
  num('rsvpPivotOffset', 'Pivot letter offset', 'rsvp', 0, -2, 2, 1, {
    integer: true,
    description: 'Moves the red focus letter left or right within the word.',
    keywords: ['orp', 'focus'],
  }),
  num('rsvpCueOpacity', 'Cue opacity', 'rsvp', 0.22, 0.1, 0.6, 0.02, {
    description: 'The small repeated marks beside the word: open quote, open parenthesis, heading marker.',
    keywords: ['quote', 'parenthesis', 'heading'],
  }),
  num('rsvpPauseContextScale', 'Context size when paused in place', 'rsvp', 0.8, 0.4, 1, 0.05, {
    description: 'Size of the faint surrounding words shown when you pause RSVP with the . key; 1 is the same size as the word.',
    keywords: ['pause', 'context', 'surrounding', 'words', 'size', 'smaller'],
  }),
  {
    key: 'rsvpHeadingWeight',
    label: 'Heading words',
    group: 'rsvp',
    control: {
      type: 'segmented',
      options: [
        { value: 'bold', label: 'Bold' },
        { value: 'semibold', label: 'Semi-bold' },
      ],
    },
    default: 'bold',
  },
  num('rsvpFocalPoint', 'Focal point', 'rsvp', 46, 35, 55, 1, {
    unit: '%',
    integer: true,
    description: 'Where the red focus letter sits across the width. A little left of centre leaves more room for the end of the word.',
    keywords: ['orp', 'focus', 'centre', 'center', 'position', 'pivot'],
  }),
  num('rsvpLongWordMinScale', 'Shrink long words down to', 'rsvp', 0.9, 0.8, 1, 0.01, {
    description: 'A word that still does not fit is split at a hyphen.',
  }),
  toggle('rsvpSplitLongWords', 'Split words that do not fit', 'rsvp', true, { keywords: ['hyphen'] }),
  toggle('showProseOnPause', 'Show the full text when paused', 'rsvp', true),
  {
    key: 'customOrpColor',
    label: 'Focus letter colour',
    group: 'rsvp',
    control: { type: 'color', nullable: true },
    default: null,
    legacy: (raw) =>
      typeof raw.orpColor === 'string' && raw.orpColor.trim().toLowerCase() !== '#e63946' ? raw.orpColor : undefined,
  },
  num('focusLineWidth', 'Focus guide width', 'rsvp', 2, 0, 8, 1, { unit: 'px' }),
  num('focusLineHeight', 'Focus guide height', 'rsvp', 18, 8, 60, 1, { unit: 'px' }),

  // ---- Reader --------------------------------------------------------------
  toggle('showSentenceHighlight', 'Sentence highlight', 'reader', true),
  toggle('spotlightDimming', 'Dim text away from the cursor', 'reader', true, { keywords: ['spotlight'] }),
  toggle('bionicMode', 'Bionic bolding', 'reader', false, {
    description: 'Bolds the start of each word.',
    info: BIONIC_INFO,
    keywords: ['fixation', 'bold'],
  }),
  num('bionicStrength', 'Bionic strength', 'reader', 40, 20, 70, 5, {
    unit: '%',
    description: 'Share of each word set in bold.',
    info: BIONIC_INFO,
    enabledWhen: (s) => s.bionicMode,
  }),
  num('bionicEveryNth', 'Bold every nth word', 'reader', 1, 1, 4, 1, {
    integer: true,
    keywords: ['bionic'],
    enabledWhen: (s) => s.bionicMode,
  }),
  num('bionicRestOpacity', 'Opacity of the rest of the word', 'reader', 1, 0.4, 1, 0.05, {
    keywords: ['bionic'],
    enabledWhen: (s) => s.bionicMode,
  }),
  toggle('readerEdgeFade', 'Fade text at the top and bottom edge', 'reader', true, {
    description: 'Shown while the controls are hidden.',
  }),
  {
    key: 'lineFocusStyle',
    label: 'Line focus style',
    group: 'reader',
    control: {
      type: 'segmented',
      options: [
        { value: 'bar', label: 'Bar' },
        { value: 'band', label: 'Band' },
      ],
    },
    default: 'bar',
  },
  num('lineFocusBarWidth', 'Line focus bar width', 'reader', 4, 2, 8, 1, { unit: 'px' }),

  // ---- Text ----------------------------------------------------------------
  {
    key: 'fontFamily',
    label: 'Font',
    group: 'text',
    control: { type: 'select', options: FONT_OPTIONS },
    default: 'atkinson-next',
    simple: true,
    keywords: ['typeface'],
    legacy: legacyFontFamily,
  },
  num('proseFontSize', 'Text size', 'text', 19, 14, 32, 1, { unit: 'px', simple: true }),
  num('proseMeasureCh', 'Text width', 'text', 65, 30, 120, 1, { unit: 'ch', simple: true, keywords: ['measure', 'column'] }),
  num('proseLineHeight', 'Line height', 'text', 1.68, 1.3, 2.2, 0.02),
  num('letterSpacingEm', 'Letter spacing', 'text', 0, -0.02, 0.12, 0.005, { unit: 'em' }),
  num('wordSpacingEm', 'Word spacing', 'text', 0, 0, 0.5, 0.01, { unit: 'em' }),

  // ---- Appearance ----------------------------------------------------------
  {
    key: 'theme',
    label: 'Theme',
    group: 'appearance',
    control: {
      type: 'select',
      options: [
        { value: 'system', label: 'System' },
        { value: 'light', label: 'Light' },
        { value: 'sepia', label: 'Sepia' },
        { value: 'dark', label: 'Dark' },
        { value: 'oled', label: 'Black' },
        { value: 'custom', label: 'Custom' },
      ],
    },
    default: 'system',
    simple: true,
    keywords: ['dark', 'colour', 'color'],
    legacy: (raw) => {
      if (!('darkMode' in raw)) return undefined;
      if (raw.darkMode === true || raw.darkMode === 'dark') return 'dark';
      if (raw.darkMode === false || raw.darkMode === 'light') return 'light';
      return 'system';
    },
  },
  {
    key: 'customThemeBg',
    label: 'Custom background',
    group: 'appearance',
    control: { type: 'color' },
    default: '#f4efe6',
    enabledWhen: (s) => s.theme === 'custom',
  },
  {
    key: 'customThemeText',
    label: 'Custom text colour',
    group: 'appearance',
    control: { type: 'color' },
    default: '#2b2a27',
    enabledWhen: (s) => s.theme === 'custom',
  },
  {
    key: 'pageTint',
    label: 'Page tint',
    description: 'A colour wash over the page, for comfort.',
    group: 'appearance',
    control: { type: 'color', noneValue: 'none' },
    default: 'none',
    keywords: ['overlay', 'colour', 'color'],
  },

  // ---- Content -------------------------------------------------------------
  toggle('skipCitations', 'Hide citations', 'content', false, { simple: true, keywords: ['references', 'sources'] }),
  {
    key: 'citationMarker',
    label: 'Marker for hidden citations',
    group: 'content',
    control: {
      type: 'select',
      options: [
        { value: 'quiet', label: 'Quiet (°)' },
        { value: 'src', label: '[src]' },
        { value: 'dagger', label: 'Dagger (†)' },
        { value: 'asterisk', label: 'Asterisk (*)' },
        { value: 'dot', label: 'Dot (•)' },
      ],
    },
    default: 'quiet',
    enabledWhen: (s) => s.skipCitations,
  },
  toggle('dimAsides', 'Dim asides', 'content', false, {
    simple: true,
    description: 'Greys out text in parentheses, quotes or dash asides, so they are easy to skip.',
    keywords: ['parentheses', 'brackets', 'quotes', 'dashes', 'grey', 'fade', 'parenthetical'],
  }),
  num('dimAsidesStrength', 'Aside dimming strength', 'content', 0.35, 0.1, 0.7, 0.05, {
    description: 'Nested asides are dimmed a little more.',
    keywords: ['parentheses', 'grey', 'fade'],
    enabledWhen: (s) => s.dimAsides,
  }),
  {
    key: 'dimAsidesTargets',
    label: 'Asides to dim',
    group: 'content',
    control: {
      type: 'multi',
      options: [
        { value: 'parens', label: 'Parentheses' },
        { value: 'quotes', label: 'Quotes' },
        { value: 'dashes', label: 'Dash asides' },
      ],
    },
    default: ['parens', 'dashes'],
    keywords: ['parentheses', 'brackets', 'quotes', 'dashes'],
    enabledWhen: (s) => s.dimAsides,
  },
  toggle('progressMainBodyOnly', 'Progress covers the main text only', 'content', true, {
    description: 'Progress and time left stop before references and appendices.',
  }),
  toggle('collapseReferences', 'Collapse references', 'content', true, { keywords: ['bibliography', 'hide'] }),
  toggle('collapseAppendix', 'Collapse appendices', 'content', true, {
    description: 'Also acknowledgements and supplementary material.',
    keywords: ['back matter', 'hide'],
  }),
  toggle('collapseComments', 'Collapse comments', 'content', true, { keywords: ['discussion', 'hide'] }),
  toggle('hoverCards', 'Preview cards', 'content', true, {
    description: 'Footnotes, citations and figures open in a card on hover.',
    keywords: ['popover', 'footnote'],
  }),
  num('hoverCardDelayMs', 'Preview card delay', 'content', 350, 0, 1500, 50, {
    unit: 'ms',
    enabledWhen: (s) => s.hoverCards,
  }),
  { key: 'figurePolicy', label: 'Figures', group: 'content', control: { type: 'select', options: MEDIA_OPTIONS }, default: 'pause-card' },
  { key: 'codePolicy', label: 'Code blocks', group: 'content', control: { type: 'select', options: MEDIA_OPTIONS }, default: 'pause-card' },
  { key: 'tablePolicy', label: 'Tables', group: 'content', control: { type: 'select', options: MEDIA_OPTIONS }, default: 'pause-card' },

  // ---- Feedback ------------------------------------------------------------
  toggle('keyFeedback', 'Show what a key changed', 'feedback', true, {
    description: 'The mode or speed lights up briefly when changed by key.',
  }),
  toggle('touchGestures', 'Touch gestures', 'feedback', true, {
    description: 'On touch screens, in RSVP, Guided and Split: tap to play or pause, hold to freeze; paused, tap the sides or drag sideways to move through words.',
    keywords: ['tap', 'swipe', 'hold', 'phone', 'mobile', 'tablet', 'scrub'],
  }),
  {
    key: 'touchSpeedControl',
    label: 'Speed on touch screens',
    description: 'RSVP and Split: drag up or down on the word for faster or slower, or use large - / + buttons below it.',
    group: 'feedback',
    control: {
      type: 'segmented',
      options: [
        { value: 'drag', label: 'Drag up / down' },
        { value: 'buttons', label: '- / + buttons' },
      ],
    },
    default: 'drag',
    keywords: ['touch', 'phone', 'mobile', 'tablet', 'speed', 'wpm', 'swipe', 'drag', 'buttons'],
    enabledWhen: (s) => s.touchGestures,
  },
  toggle('showKeyHints', 'Shortcut hints on controls', 'feedback', true, { keywords: ['keyboard'] }),
  toggle('completionReward', 'Mark finishing a text', 'feedback', true, { keywords: ['animation', 'reward'] }),
  {
    key: 'completionEffect',
    label: 'Finishing effect',
    description: 'Scales with how much you read in this sitting.',
    group: 'feedback',
    control: {
      type: 'segmented',
      options: [
        { value: 'burn', label: 'Burning line' },
        { value: 'confetti', label: 'Confetti' },
        { value: 'off', label: 'None' },
      ],
    },
    default: 'burn',
    keywords: ['animation', 'celebration', 'confetti', 'reward'],
    enabledWhen: (s) => s.completionReward,
  },
  toggle('trackReadingStats', 'Reading statistics', 'feedback', true, {
    description: 'Counts words read. Kept on this device only.',
    keywords: ['words', 'today', 'week'],
  }),

  // ---- Read aloud ----------------------------------------------------------
  toggle('ttsEnabled', 'Read aloud', 'audio', false, { keywords: ['tts', 'speech', 'voice'] }),
  { key: 'ttsVoiceURI', label: 'Voice', group: 'audio', control: { type: 'voice' }, default: null },
  num('ttsRate', 'Voice speed', 'audio', 1.0, 0.5, 3.0, 0.1, { unit: '×' }),

  // ---- Opening and window --------------------------------------------------
  {
    key: 'defaultMode',
    label: 'Default mode',
    group: 'window',
    control: { type: 'segmented', options: MODE_OPTIONS },
    default: 'rsvp',
    simple: true,
  },
  {
    key: 'lastPacedMode',
    label: 'Last paced mode',
    group: 'window',
    control: { type: 'hidden' },
    default: 'guided',
    validate: (v) => (v === 'rsvp' || v === 'guided' || v === 'split' ? v : undefined),
  },
  {
    key: 'preferredSurface',
    label: 'Open in',
    group: 'window',
    control: {
      type: 'select',
      options: [
        { value: 'overlay', label: 'Over the page' },
        { value: 'window', label: 'Window' },
        { value: 'tab', label: 'Tab' },
        { value: 'sidepanel', label: 'Side panel' },
      ],
    },
    default: 'overlay',
    platforms: ['extension'],
    legacy: (raw) => (typeof raw.openInWindow === 'boolean' ? (raw.openInWindow === false ? 'tab' : 'window') : undefined),
  },
  num('windowWidth', 'Window width', 'window', 880, 400, 2400, 10, { unit: 'px', number: true, platforms: ['extension'] }),
  num('windowHeight', 'Window height', 'window', 620, 260, 1600, 10, { unit: 'px', number: true, platforms: ['extension'] }),
] as SettingDescriptor[];

const DESCRIPTOR_BY_KEY = new Map<string, SettingDescriptor>(SETTING_DESCRIPTORS.map((d) => [d.key, d]));

export function descriptorFor(key: keyof NovaSettings): SettingDescriptor | undefined {
  return DESCRIPTOR_BY_KEY.get(key);
}

export const DEFAULT_SETTINGS: NovaSettings = Object.fromEntries(
  SETTING_DESCRIPTORS.map((d) => [d.key, d.default]),
) as unknown as NovaSettings;

function finiteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** A usable value for the descriptor's control, or undefined */
function coerce(d: SettingDescriptor, value: unknown): unknown {
  if (d.validate) return d.validate(value);
  const c = d.control;
  switch (c.type) {
    case 'toggle':
      return typeof value === 'boolean' ? value : undefined;
    case 'slider':
    case 'number': {
      const n = finiteNumber(value);
      if (n === undefined) return undefined;
      const clamped = Math.min(c.max, Math.max(c.min, n));
      return c.integer ? Math.round(clamped) : clamped;
    }
    case 'select':
    case 'segmented':
      return c.options.some((o) => o.value === value) ? value : undefined;
    case 'multi': {
      if (!Array.isArray(value)) return undefined;
      const allowed = new Set(c.options.map((o) => o.value));
      return c.options.map((o) => o.value).filter((v) => allowed.has(v) && value.includes(v));
    }
    case 'color': {
      if (value === null) return c.nullable ? null : undefined;
      if (typeof value !== 'string') return undefined;
      const v = value.trim();
      if (c.noneValue !== undefined && v === c.noneValue) return v;
      return VALID_HEX_COLOR_RE.test(v) ? v : undefined;
    }
    case 'voice':
      return typeof value === 'string' || value === null ? value : undefined;
    case 'hidden':
      return undefined;
  }
}

/**
 * Normalizes stored settings of any age: old keys are migrated, every known key is
 * validated / clamped by its descriptor, and pending SETTINGS_STEPS are applied. Keys
 * this build doesn't know are passed through untouched, so a newer build's settings
 * survive a sync round trip.
 */
export function validateSettings(
  raw: Record<string, unknown> = {},
  steps: readonly SettingsStep[] = SETTINGS_STEPS,
): NovaSettings {
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!DESCRIPTOR_BY_KEY.has(key) && !CONSUMED_KEYS.includes(key)) next[key] = raw[key];
  }

  for (const d of SETTING_DESCRIPTORS) {
    let value = coerce(d, raw[d.key]);
    if (value === undefined && d.legacy) value = coerce(d, d.legacy(raw));
    next[d.key] = value === undefined ? d.default : value;
  }

  // One-time default changes for settings stored by an older build
  const storedVersion = Math.max(0, Math.floor(finiteNumber(raw.settingsVersion) ?? 0));
  for (const step of steps) {
    if (step.version <= storedVersion) continue;
    if ('derive' in step) {
      if (raw[step.key] !== undefined) continue;
      const d = DESCRIPTOR_BY_KEY.get(step.key);
      const derived = step.derive(raw, storedVersion);
      const value = d && derived !== undefined ? coerce(d, derived) : undefined;
      if (value !== undefined) next[step.key] = value;
    } else if (next[step.key] === step.from) {
      next[step.key] = step.to;
    }
  }
  next.settingsVersion = Math.max(SETTINGS_VERSION, storedVersion, ...steps.map((step) => step.version));

  return next as unknown as NovaSettings;
}

/** Shown in this build's settings views (not hidden, and meant for this platform) */
export function settingShownOn(d: SettingDescriptor, kind: PlatformKind): boolean {
  return d.control.type !== 'hidden' && (!d.platforms || d.platforms.includes(kind));
}

/** Settings shown on `kind` whose label, description, keywords or group match every word of the query */
export function searchSettings(query: string, kind: PlatformKind = 'extension'): SettingDescriptor[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = SETTING_DESCRIPTORS.filter((d) => settingShownOn(d, kind));
  if (words.length === 0) return visible;
  return visible.filter((d) => {
    const group = SETTING_GROUPS.find((g) => g.id === d.group)?.label ?? '';
    const hay = [d.label, d.description ?? '', group, ...(d.keywords ?? [])].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
