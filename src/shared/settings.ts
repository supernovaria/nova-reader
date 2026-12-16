import type { MediaPolicy, ReaderMode, ReaderSurface, ResolvedTheme, ThemeChoice } from './types';

export type FontFamilyChoice = 'atkinson' | 'literata' | 'system' | 'mono';
/** CSS font stacks for the reading font choice */
export const FONT_STACK_MAP: Record<FontFamilyChoice, string> = {
  atkinson: "'Atkinson Hyperlegible', sans-serif",
  literata: "'Literata', Georgia, serif",
  system: 'system-ui, -apple-system, sans-serif',
  mono: "'JetBrains Mono', monospace",
};

export type CitationMarkerStyle = 'quiet' | 'src' | 'dagger' | 'asterisk' | 'dot';

/** [single source, several sources] */
export const CITATION_MARKER_GLYPHS: Record<CitationMarkerStyle, readonly [string, string]> = {
  quiet: ['\u00B0', '+'],
  src: ['[src]', '[srcs]'],
  dagger: ['\u2020', '\u2021'],
  asterisk: ['*', '**'],
  dot: ['\u2022', '\u2022\u2022'],
};

/** Modes that advance on their own (everything except Reader) */
export type PacedMode = Exclude<ReaderMode, 'prose'>;

/**
 * Version of the stored settings shape. Stored settings without one count as 0.
 * Bump it when adding a step to SETTINGS_STEPS.
 */
export const SETTINGS_VERSION = 1;

/**
 * One-time change of a default for existing installs: applied once, when the stored
 * settings are older than `version`, and only if the value still equals the old default
 * (so a value the user chose is left alone).
 */
export interface SettingsStep {
  version: number;
  key: keyof NovaSettings;
  from: unknown;
  to: unknown;
}

export const SETTINGS_STEPS: readonly SettingsStep[] = [];

/** v1 keys that migrate into a current key; dropped once read so they can't re-apply */
const LEGACY_KEYS = ['darkMode', 'fontSize', 'orpColor', 'openInWindow'] as const;

export interface NovaSettings {
  settingsVersion: number;

  // Speed & Target Ramp
  wpm: number;
  wpmStep: number;
  targetWpm: number;
  targetWpmRampMinutes: number;

  // Timing multipliers (relative to base word delay)
  commaDelayMultiplier: number;
  periodDelayMultiplier: number;
  semicolonDelayMultiplier: number;
  colonDelayMultiplier: number;
  paragraphDelayMultiplier: number;
  emphasisDelayMultiplier: number;
  headingDelayMultiplier: number;
  headingPauseMs: number;
  longWordExtraMs: number;
  longWordThreshold: number;
  /** Long words: extra % of the base interval per letter past longWordThreshold… */
  longWordLetterPct: number;
  /** …up to this many % */
  longWordMaxPct: number;

  // Resume ramp-up
  rampUpWords: number;
  rampUpStartFraction: number;
  resumeQuickMs: number;
  resumeQuickFraction: number;
  resumeMediumMs: number;
  resumeMediumFraction: number;

  // Reading modes & intelligent pacing
  defaultMode: ReaderMode;
  /** The paced mode used last; Play in Reader resumes it */
  lastPacedMode: PacedMode;
  preferredSurface: ReaderSurface;
  chunkSize: 1 | 2 | 3;
  adaptivePacing: boolean;
  adaptivePacingStrength: number;
  skipCitations: boolean;
  /** Progress, words and time left cover the main text only (not appendix / references) */
  progressMainBodyOnly: boolean;
  /** Glyph shown in place of hidden citations (prose views) */
  citationMarker: CitationMarkerStyle;
  showProseOnPause: boolean;
  spotlightDimming: boolean;
  bionicMode: boolean;
  /** Share of each word set in bold by bionic mode, in percent */
  bionicStrength: number;
  showSentenceHighlight: boolean;
  autoPauseOnBlur: boolean;

  // Media handling policies
  figurePolicy: MediaPolicy;
  codePolicy: MediaPolicy;
  tablePolicy: MediaPolicy;

  // Appearance & Typography
  theme: ThemeChoice;
  fontFamily: FontFamilyChoice;
  rsvpFontSize: number;
  proseFontSize: number;
  proseMeasureCh: number;
  proseLineHeight: number;
  customOrpColor: string | null;
  focusLineWidth: number;
  focusLineHeight: number;
  contextOpacity: number;
  contextWords: number;

  // TTS / Dual-channel audio
  ttsEnabled: boolean;
  ttsVoiceURI: string | null;
  ttsRate: number;

  // Popup window dimensions
  windowWidth: number;
  windowHeight: number;

  // Keybindings
  keyPause: string;
  keySlower: string;
  keyFaster: string;
  keyWordBack: string;
  keyWordForward: string;
  keyParagraphBack: string;
  keyParagraphForward: string;
  keyRewindSentence: string;
  keyToggleMode: string;
  keyBookmark: string;
  keyToggleTts: string;
  keyToggleTargetRamp: string;
  keyToggleCitations: string;
}

export const DEFAULT_SETTINGS: NovaSettings = {
  settingsVersion: SETTINGS_VERSION,

  // Speed & Target Ramp
  wpm: 310,
  wpmStep: 10,
  targetWpm: 0,
  targetWpmRampMinutes: 5,

  // Timing multipliers
  commaDelayMultiplier: 1.5,
  periodDelayMultiplier: 2.0,
  semicolonDelayMultiplier: 2.0,
  colonDelayMultiplier: 1.5,
  paragraphDelayMultiplier: 2.5,
  emphasisDelayMultiplier: 1.2,
  headingDelayMultiplier: 1.3,
  headingPauseMs: 150,
  longWordExtraMs: 0,
  longWordThreshold: 8,
  longWordLetterPct: 2.5,
  longWordMaxPct: 20,

  // Resume ramp-up
  rampUpWords: 5,
  rampUpStartFraction: 0.5,
  resumeQuickMs: 1000,
  resumeQuickFraction: 0.8,
  resumeMediumMs: 2000,
  resumeMediumFraction: 0.65,

  // Reading modes & intelligent pacing
  defaultMode: 'rsvp',
  lastPacedMode: 'guided',
  preferredSurface: 'overlay',
  chunkSize: 1,
  adaptivePacing: true,
  adaptivePacingStrength: 1.0,
  skipCitations: false,
  progressMainBodyOnly: true,
  citationMarker: 'quiet',
  showProseOnPause: true,
  spotlightDimming: true,
  bionicMode: false,
  bionicStrength: 40,
  showSentenceHighlight: true,
  autoPauseOnBlur: true,

  // Media handling policies
  figurePolicy: 'pause-card',
  codePolicy: 'pause-card',
  tablePolicy: 'pause-card',

  // Appearance & Typography
  theme: 'system',
  fontFamily: 'atkinson',
  rsvpFontSize: 48,
  proseFontSize: 19,
  proseMeasureCh: 65,
  proseLineHeight: 1.68,
  customOrpColor: null,
  focusLineWidth: 2,
  focusLineHeight: 18,
  contextOpacity: 0.18,
  contextWords: 12,

  // TTS / Dual-channel audio
  ttsEnabled: false,
  ttsVoiceURI: null,
  ttsRate: 1.0,

  // Popup window dimensions
  windowWidth: 880,
  windowHeight: 620,

  // Keybindings
  keyPause: ' ',
  keySlower: 's',
  keyFaster: 'd',
  keyWordBack: 'ArrowLeft',
  keyWordForward: 'ArrowRight',
  keyParagraphBack: 'ArrowUp',
  keyParagraphForward: 'ArrowDown',
  keyRewindSentence: 'r',
  keyToggleMode: 'm',
  keyBookmark: 'b',
  keyToggleTts: 'v',
  keyToggleTargetRamp: 'w',
  keyToggleCitations: 'c',
};

const VALID_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function finiteNumber(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function isOneOf<T extends string>(val: unknown, allowed: readonly T[]): val is T {
  return typeof val === 'string' && (allowed as readonly string[]).includes(val);
}

export function resolveTheme(theme: ThemeChoice, prefersDark: boolean): ResolvedTheme {
  if (theme === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  return theme;
}

/**
 * Normalizes stored settings of any age: v1 keys are migrated, every known key is
 * validated / clamped (a new setting needs its line here or it stays at its default),
 * and pending SETTINGS_STEPS are applied. Keys this build doesn't know are passed
 * through untouched, so a newer build's settings survive a sync round trip.
 */
export function migrateV1Settings(
  raw: Record<string, unknown> = {},
  steps: readonly SettingsStep[] = SETTINGS_STEPS,
): NovaSettings {
  const unknown: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!(key in DEFAULT_SETTINGS) && !(LEGACY_KEYS as readonly string[]).includes(key)) {
      unknown[key] = raw[key];
    }
  }
  const next: NovaSettings = { ...unknown, ...DEFAULT_SETTINGS };

  // Speed & Target Ramp
  next.wpm = clamp(finiteNumber(raw.wpm, DEFAULT_SETTINGS.wpm), 50, 1500);
  next.wpmStep = clamp(finiteNumber(raw.wpmStep, DEFAULT_SETTINGS.wpmStep), 1, 100);
  next.targetWpm = clamp(finiteNumber(raw.targetWpm, DEFAULT_SETTINGS.targetWpm), 0, 1500);
  const rampMin = Number(raw.targetWpmRampMinutes);
  next.targetWpmRampMinutes = Number.isFinite(rampMin) && rampMin >= 0.5 ? rampMin : 5;

  // Timing multipliers
  next.commaDelayMultiplier = clamp(finiteNumber(raw.commaDelayMultiplier, DEFAULT_SETTINGS.commaDelayMultiplier), 0.5, 5);
  next.periodDelayMultiplier = clamp(finiteNumber(raw.periodDelayMultiplier, DEFAULT_SETTINGS.periodDelayMultiplier), 0.5, 6);
  next.semicolonDelayMultiplier = clamp(finiteNumber(raw.semicolonDelayMultiplier, DEFAULT_SETTINGS.semicolonDelayMultiplier), 0.5, 6);
  next.colonDelayMultiplier = clamp(finiteNumber(raw.colonDelayMultiplier, DEFAULT_SETTINGS.colonDelayMultiplier), 0.5, 6);
  next.paragraphDelayMultiplier = clamp(finiteNumber(raw.paragraphDelayMultiplier, DEFAULT_SETTINGS.paragraphDelayMultiplier), 0.5, 8);
  next.emphasisDelayMultiplier = clamp(finiteNumber(raw.emphasisDelayMultiplier, DEFAULT_SETTINGS.emphasisDelayMultiplier), 0.5, 4);
  next.headingDelayMultiplier = clamp(finiteNumber(raw.headingDelayMultiplier, DEFAULT_SETTINGS.headingDelayMultiplier), 0.5, 4);
  next.headingPauseMs = clamp(finiteNumber(raw.headingPauseMs, DEFAULT_SETTINGS.headingPauseMs), 0, 2000);
  next.longWordExtraMs = clamp(finiteNumber(raw.longWordExtraMs, DEFAULT_SETTINGS.longWordExtraMs), 0, 200);
  next.longWordThreshold = clamp(finiteNumber(raw.longWordThreshold, DEFAULT_SETTINGS.longWordThreshold), 3, 25);
  next.longWordLetterPct = clamp(finiteNumber(raw.longWordLetterPct, DEFAULT_SETTINGS.longWordLetterPct), 0, 10);
  next.longWordMaxPct = clamp(finiteNumber(raw.longWordMaxPct, DEFAULT_SETTINGS.longWordMaxPct), 0, 100);

  // Resume ramp-up
  next.rampUpWords = clamp(finiteNumber(raw.rampUpWords, DEFAULT_SETTINGS.rampUpWords), 0, 30);
  next.rampUpStartFraction = clamp(finiteNumber(raw.rampUpStartFraction, DEFAULT_SETTINGS.rampUpStartFraction), 0.1, 1);
  next.resumeQuickMs = clamp(finiteNumber(raw.resumeQuickMs, DEFAULT_SETTINGS.resumeQuickMs), 0, 10000);
  next.resumeQuickFraction = clamp(finiteNumber(raw.resumeQuickFraction, DEFAULT_SETTINGS.resumeQuickFraction), 0.1, 1);
  next.resumeMediumMs = clamp(finiteNumber(raw.resumeMediumMs, DEFAULT_SETTINGS.resumeMediumMs), 0, 20000);
  next.resumeMediumFraction = clamp(finiteNumber(raw.resumeMediumFraction, DEFAULT_SETTINGS.resumeMediumFraction), 0.1, 1);

  // Reading modes & v2 options
  if (isOneOf(raw.defaultMode, ['rsvp', 'guided', 'split', 'prose'] as const)) {
    next.defaultMode = raw.defaultMode;
  }
  if (isOneOf(raw.lastPacedMode, ['rsvp', 'guided', 'split'] as const)) {
    next.lastPacedMode = raw.lastPacedMode;
  }
  if (isOneOf(raw.preferredSurface, ['overlay', 'window', 'tab', 'sidepanel'] as const)) {
    next.preferredSurface = raw.preferredSurface;
  } else if (typeof raw.openInWindow === 'boolean') {
    next.preferredSurface = raw.openInWindow === false ? 'tab' : 'window';
  }

  if (raw.chunkSize === 1 || raw.chunkSize === 2 || raw.chunkSize === 3) {
    next.chunkSize = raw.chunkSize;
  }
  if (typeof raw.adaptivePacing === 'boolean') next.adaptivePacing = raw.adaptivePacing;
  next.adaptivePacingStrength = clamp(finiteNumber(raw.adaptivePacingStrength, DEFAULT_SETTINGS.adaptivePacingStrength), 0, 2);
  if (typeof raw.skipCitations === 'boolean') next.skipCitations = raw.skipCitations;
  if (typeof raw.progressMainBodyOnly === 'boolean') next.progressMainBodyOnly = raw.progressMainBodyOnly;
  if (isOneOf(raw.citationMarker, ['quiet', 'src', 'dagger', 'asterisk', 'dot'] as const)) {
    next.citationMarker = raw.citationMarker;
  }
  if (typeof raw.showProseOnPause === 'boolean') next.showProseOnPause = raw.showProseOnPause;
  if (typeof raw.spotlightDimming === 'boolean') next.spotlightDimming = raw.spotlightDimming;
  if (typeof raw.bionicMode === 'boolean') next.bionicMode = raw.bionicMode;
  next.bionicStrength = clamp(finiteNumber(raw.bionicStrength, DEFAULT_SETTINGS.bionicStrength), 20, 70);
  if (typeof raw.showSentenceHighlight === 'boolean') next.showSentenceHighlight = raw.showSentenceHighlight;
  if (typeof raw.autoPauseOnBlur === 'boolean') next.autoPauseOnBlur = raw.autoPauseOnBlur;

  if (isOneOf(raw.figurePolicy, ['pause-card', 'brief-prose', 'skip'] as const)) next.figurePolicy = raw.figurePolicy;
  if (isOneOf(raw.codePolicy, ['pause-card', 'brief-prose', 'skip'] as const)) next.codePolicy = raw.codePolicy;
  if (isOneOf(raw.tablePolicy, ['pause-card', 'brief-prose', 'skip'] as const)) next.tablePolicy = raw.tablePolicy;

  // Theme migration
  if (isOneOf(raw.theme, ['system', 'light', 'sepia', 'dark', 'oled'] as const)) {
    next.theme = raw.theme;
  } else if ('darkMode' in raw) {
    if (raw.darkMode === true || raw.darkMode === 'dark') {
      next.theme = 'dark';
    } else if (raw.darkMode === false || raw.darkMode === 'light') {
      next.theme = 'light';
    } else {
      next.theme = 'system';
    }
  }

  // Font family migration
  if (typeof raw.fontFamily === 'string') {
    const ff = raw.fontFamily.trim();
    if (/literata|georgia|serif/i.test(ff) && !/sans-serif/i.test(ff)) {
      next.fontFamily = 'literata';
    } else if (/mono|consolas/i.test(ff)) {
      next.fontFamily = 'mono';
    } else if (/segoe|system-ui|inter|^system$/i.test(ff)) {
      next.fontFamily = 'system';
    } else {
      next.fontFamily = 'atkinson';
    }
  }

  // RSVP & Prose typography
  const rawRsvpSize = typeof raw.rsvpFontSize === 'number'
    ? raw.rsvpFontSize
    : typeof raw.fontSize === 'number'
      ? raw.fontSize
      : DEFAULT_SETTINGS.rsvpFontSize;
  next.rsvpFontSize = clamp(finiteNumber(rawRsvpSize, DEFAULT_SETTINGS.rsvpFontSize), 24, 110);
  next.proseFontSize = clamp(finiteNumber(raw.proseFontSize, DEFAULT_SETTINGS.proseFontSize), 14, 32);
  next.proseMeasureCh = clamp(finiteNumber(raw.proseMeasureCh, DEFAULT_SETTINGS.proseMeasureCh), 30, 120);
  next.proseLineHeight = clamp(finiteNumber(raw.proseLineHeight, DEFAULT_SETTINGS.proseLineHeight), 1.3, 2.2);

  // Custom ORP color
  if (typeof raw.customOrpColor === 'string' && VALID_HEX_COLOR_RE.test(raw.customOrpColor.trim())) {
    next.customOrpColor = raw.customOrpColor.trim();
  } else if (
    typeof raw.orpColor === 'string' &&
    VALID_HEX_COLOR_RE.test(raw.orpColor.trim()) &&
    raw.orpColor.trim().toLowerCase() !== '#e63946'
  ) {
    next.customOrpColor = raw.orpColor.trim();
  }

  next.focusLineWidth = clamp(finiteNumber(raw.focusLineWidth, DEFAULT_SETTINGS.focusLineWidth), 0, 8);
  next.focusLineHeight = clamp(finiteNumber(raw.focusLineHeight, DEFAULT_SETTINGS.focusLineHeight), 8, 60);
  next.contextOpacity = clamp(finiteNumber(raw.contextOpacity, DEFAULT_SETTINGS.contextOpacity), 0, 1);
  next.contextWords = clamp(finiteNumber(raw.contextWords, DEFAULT_SETTINGS.contextWords), 3, 40);

  // TTS
  if (typeof raw.ttsEnabled === 'boolean') next.ttsEnabled = raw.ttsEnabled;
  if (typeof raw.ttsVoiceURI === 'string' || raw.ttsVoiceURI === null) next.ttsVoiceURI = raw.ttsVoiceURI;
  next.ttsRate = clamp(finiteNumber(raw.ttsRate, DEFAULT_SETTINGS.ttsRate), 0.5, 3.0);

  // Window dimensions
  next.windowWidth = clamp(finiteNumber(raw.windowWidth, DEFAULT_SETTINGS.windowWidth), 400, 2400);
  next.windowHeight = clamp(finiteNumber(raw.windowHeight, DEFAULT_SETTINGS.windowHeight), 260, 1600);

  // Keybindings
  const keyFields = [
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
  for (const k of keyFields) {
    if (typeof raw[k] === 'string' && (raw[k] as string).length > 0) {
      next[k] = raw[k] as string;
    }
  }

  // One-time default changes for settings stored by an older build
  const storedVersion = Math.max(0, Math.floor(finiteNumber(raw.settingsVersion, 0)));
  const target = next as unknown as Record<string, unknown>;
  for (const step of steps) {
    if (step.version > storedVersion && target[step.key] === step.from) {
      target[step.key] = step.to;
    }
  }
  next.settingsVersion = Math.max(
    SETTINGS_VERSION,
    storedVersion,
    ...steps.map((step) => step.version),
  );

  return next;
}
