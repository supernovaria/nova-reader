import type { ResumeEaseStrength } from './resume-ease';
import type { MediaPolicy, ReaderMode, ReaderSurface, ResolvedTheme, ThemeChoice } from './types';

export type FontFamilyChoice = 'atkinson-next' | 'source-serif' | 'inter' | 'literata' | 'system' | 'mono';
/** CSS font stacks for the reading font choice */
export const FONT_STACK_MAP: Record<FontFamilyChoice, string> = {
  'atkinson-next': "'Atkinson Hyperlegible Next', sans-serif",
  'source-serif': "'Source Serif 4', Georgia, serif",
  inter: "'Inter', system-ui, sans-serif",
  literata: "'Literata', Georgia, serif",
  system: 'system-ui, -apple-system, sans-serif',
  mono: "'JetBrains Mono', monospace",
};

/** Display names for the font pickers, in picker order */
export const FONT_CHOICES: readonly { id: FontFamilyChoice; label: string }[] = [
  { id: 'atkinson-next', label: 'Atkinson Hyperlegible Next' },
  { id: 'source-serif', label: 'Source Serif 4' },
  { id: 'inter', label: 'Inter' },
  { id: 'literata', label: 'Literata' },
  { id: 'system', label: 'System' },
  { id: 'mono', label: 'JetBrains Mono' },
];

/** Font stack for a choice; unknown ids (from a newer build) fall back to the default face */
export function fontStack(choice: string): string {
  return (FONT_STACK_MAP as Record<string, string>)[choice] ?? FONT_STACK_MAP['atkinson-next'];
}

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
  /**
   * How much resuming after a pause eases in (start speed, back-step); one level in place
   * of 3.6's resumeQuick* / resumeMedium* / backStepMinPauseMs / backStepWords, which are
   * derived from it (src/shared/resume-ease.ts). Those old keys are only read to migrate
   * and are left in storage for older synced installs.
   */
  resumeEaseStrength: ResumeEaseStrength;
  /** Resuming after a longer pause starts a word or two earlier (how far: resumeEaseStrength) */
  backStepOnResume: boolean;

  // Blink nudge (word fades out and back at a sentence end) and rest reminder
  blinkNudge: boolean;
  blinkNudgeIntervalSec: number;
  /** fade: the word fades out and back; flash: the reading area briefly lightens */
  blinkNudgeStyle: 'fade' | 'flash' | 'flash-invert';
  /**
   * Fade cue: fade out + hold + fade in, in ms (split by fixed ratios, src/shared/blink.ts);
   * replaces 3.6's blinkNudgeFadeOutMs / HoldMs / FadeInMs (read only to migrate, left in
   * storage). How often a blink comes is blinkNudgeIntervalSec, a separate setting.
   */
  blinkNudgeLengthMs: number;
  restNudge: boolean;
  restNudgeIntervalMin: number;
  /** The rest card is skipped only by holding Space this long */
  restNudgeHoldToSkipMs: number;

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
  /** Grey out text inside parentheses, quotes and dash asides in the laid-out text */
  dimAsides: boolean;
  /** How much asides are dimmed, 0.1 (barely) to 0.7 (faint); nesting adds a little */
  dimAsidesStrength: number;
  /** Which asides to dim */
  dimAsidesTargets: Array<'parens' | 'quotes' | 'dashes'>;
  showProseOnPause: boolean;
  spotlightDimming: boolean;
  bionicMode: boolean;
  /** Share of each word set in bold by bionic mode, in percent */
  bionicStrength: number;
  /** Bionic bolding on every nth word only (1 = every word) */
  bionicEveryNth: number;
  /** Opacity of the non-bold part of a bionic word */
  bionicRestOpacity: number;
  showSentenceHighlight: boolean;
  autoPauseOnBlur: boolean;

  // Sections, cards
  collapseReferences: boolean;
  collapseAppendix: boolean;
  collapseComments: boolean;
  hoverCards: boolean;
  hoverCardDelayMs: number;

  // Media handling policies
  figurePolicy: MediaPolicy;
  codePolicy: MediaPolicy;
  tablePolicy: MediaPolicy;

  // Appearance & Typography
  theme: ThemeChoice;
  /** Colours of the 'custom' theme */
  customThemeBg: string;
  customThemeText: string;
  /** 'none' or a colour washed over the page */
  pageTint: string;
  fontFamily: FontFamilyChoice;
  /** 'same' follows fontFamily */
  rsvpFontFamily: FontFamilyChoice | 'same';
  rsvpFontSize: number;
  /** Shifts the pivot (ORP) letter by this many letters */
  rsvpPivotOffset: number;
  /** A word wider than the stage shrinks down to this scale, then is split */
  rsvpLongWordMinScale: number;
  rsvpSplitLongWords: boolean;
  /** Opacity of the small repeated RSVP cues (open quote / parenthesis, heading marker) */
  rsvpCueOpacity: number;
  /** Size of the faint context words shown when RSVP is paused with `.` (1 = same as the word) */
  rsvpPauseContextScale: number;
  rsvpHeadingWeight: 'bold' | 'semibold';
  /** Where the ORP letter and focus lines sit, as a percentage of the stage width */
  rsvpFocalPoint: number;
  proseFontSize: number;
  proseMeasureCh: number;
  proseLineHeight: number;
  letterSpacingEm: number;
  wordSpacingEm: number;
  readerEdgeFade: boolean;
  lineFocusStyle: 'bar' | 'band';
  lineFocusBarWidth: number;
  customOrpColor: string | null;
  focusLineWidth: number;
  focusLineHeight: number;

  // Feedback
  /** Mode pill / speed readout light up when changed by key */
  keyFeedback: boolean;
  /** Touch (paced modes): tap plays / pauses, hold peeks; paused, side taps and sideways drags move through words */
  touchGestures: boolean;
  /** Touch, RSVP / Split: change speed by dragging up / down, or with large - / + buttons */
  touchSpeedControl: 'drag' | 'buttons';
  showKeyHints: boolean;
  completionReward: boolean;
  /** Effect drawn on finishing (with completionReward on) */
  completionEffect: 'burn' | 'confetti' | 'off';
  trackReadingStats: boolean;

  // TTS / Dual-channel audio
  ttsEnabled: boolean;
  ttsVoiceURI: string | null;
  ttsRate: number;

  // Popup window dimensions
  windowWidth: number;
  windowHeight: number;
}

function hexLuminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n)) return 1;
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

/**
 * The built-in theme to render with. A custom theme resolves to the built-in one
 * nearest its background (its own colours are applied on top by the shell).
 */
export function resolveTheme(theme: ThemeChoice, prefersDark: boolean, customBg?: string): ResolvedTheme {
  if (theme === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  if (theme === 'custom') {
    return customBg && hexLuminance(customBg) < 0.4 ? 'dark' : 'light';
  }
  return theme;
}

export {
  DEFAULT_SETTINGS,
  SETTINGS_STEPS,
  SETTINGS_VERSION,
  validateSettings,
  type SettingsStep,
} from './setting-descriptors';
import { validateSettings } from './setting-descriptors';

/** @deprecated name kept for existing callers; use validateSettings */
export const migrateV1Settings = validateSettings;
