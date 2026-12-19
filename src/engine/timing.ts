import type { NovaSettings } from '../shared/settings';
import { endsSentence } from '../ingestion/tokenizer';
import { TokenFlag, type NovaDocument } from '../shared/types';

/** Closing quotes / brackets that may follow the punctuation: `environment.”`, `…),` */
const CLAUSE_PUNCT_RE = /([,;:])["'”’)\]]*$/;

/**
 * Pause-worthy punctuation at the end of a word as shown: '.' for a real sentence end
 * (the tokenizer's rule, so `e.g.`, `al.`, `Fig.` don't count), else ',', ';' or ':'.
 */
function terminalPunct(word: string): '.' | ',' | ';' | ':' | '' {
  if (endsSentence(word)) return '.';
  const m = CLAUSE_PUNCT_RE.exec(word);
  return m ? (m[1] as ',' | ';' | ':') : '';
}

/**
 * Logistic S-curve easing on [0, 1] -> [0, 1]:
 * slow start, brisk middle, gentle approach to target.
 */
export function logisticEase(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const k = 10;
  const mid = 0.5;
  const raw = 1 / (1 + Math.exp(-k * (clamped - mid)));
  const low = 1 / (1 + Math.exp(-k * (0 - mid)));
  const high = 1 / (1 + Math.exp(-k * (1 - mid)));
  return (raw - low) / (high - low);
}

/** The settings a token's delay depends on (WPM aside) */
export const TIMING_SETTING_KEYS = [
  'skipCitations',
  'periodDelayMultiplier',
  'semicolonDelayMultiplier',
  'commaDelayMultiplier',
  'colonDelayMultiplier',
  'paragraphDelayMultiplier',
  'emphasisDelayMultiplier',
  'headingDelayMultiplier',
  'longWordThreshold',
  'longWordExtraMs',
  'longWordLetterPct',
  'longWordMaxPct',
  'headingPauseMs',
  'adaptivePacing',
  'adaptivePacingStrength',
  'chunkSize',
] as const satisfies readonly (keyof NovaSettings)[];

export type TimingSettings = Pick<NovaSettings, (typeof TIMING_SETTING_KEYS)[number]>;

/** A key that changes exactly when one of the timing settings does */
export function timingSettingsKey(settings: TimingSettings): string {
  return TIMING_SETTING_KEYS.map((k) => String(settings[k])).join('|');
}

/**
 * A token's delay is linear in the base interval (60000 / WPM): `base * perBase + fixed`.
 * Both coefficients depend only on the document and the timing settings, so a WPM change
 * (including the speed ramp, every word) needs no per-token work.
 */
export interface TokenDelayCoefficients {
  perBase: number;
  fixed: number;
}

const ZERO_COEFFICIENTS: TokenDelayCoefficients = { perBase: 0, fixed: 0 };

export function getTokenDelayCoefficients(
  doc: NovaDocument,
  index: number,
  settings: TimingSettings,
): TokenDelayCoefficients {
  const tokens = doc.tokens;
  if (index < 0 || index >= tokens.length) return ZERO_COEFFICIENTS;

  const token = tokens[index];
  if (settings.skipCitations && (token.flags & TokenFlag.Citation)) {
    return ZERO_COEFFICIENTS;
  }

  const word =
    settings.skipCitations && token.strippedDisplay != null
      ? token.strippedDisplay
      : token.display;

  if (!word) return ZERO_COEFFICIENTS;

  // Inherit terminal punctuation & BlockEnd from an immediately following skipped citation run
  let effectiveEndIdx = index;
  let punct = terminalPunct(word);
  let effectiveFlags = token.flags;

  if (settings.skipCitations) {
    let k = index + 1;
    while (k < tokens.length && (tokens[k].flags & TokenFlag.Citation)) {
      effectiveEndIdx = k;
      effectiveFlags |= tokens[k].flags & TokenFlag.BlockEnd;
      k++;
    }
    if (effectiveEndIdx > index && !punct) {
      punct = terminalPunct(tokens[effectiveEndIdx].display);
    }
  }

  let multiplier = 1;
  if (punct === '.') {
    multiplier = settings.periodDelayMultiplier;
  } else if (punct === ';') {
    multiplier = settings.semicolonDelayMultiplier;
  } else if (punct === ',') {
    const nextToken = tokens[effectiveEndIdx + 1];
    if (nextToken && /^\d/.test(nextToken.display)) {
      multiplier = 1;
    } else {
      multiplier = settings.commaDelayMultiplier;
    }
  } else if (punct === ':') {
    multiplier = settings.colonDelayMultiplier;
  } else if (word === '\u2014') {
    multiplier = settings.commaDelayMultiplier;
  }

  if (effectiveFlags & TokenFlag.BlockEnd) {
    multiplier = Math.max(multiplier, settings.paragraphDelayMultiplier);
  }

  // Compound words with slashes or en/em dashes inside the token
  if (word !== '\u2014') {
    const slashes = (word.match(/\//g) || []).length;
    const enDashes = (word.match(/\u2013/g) || []).length;
    const emDashes = (word.match(/\u2014/g) || []).length;
    const compoundExtra = slashes * 0.8 + enDashes * 0.8 + emDashes * 0.53;
    if (compoundExtra > 0) {
      multiplier = Math.max(multiplier, 1 + compoundExtra);
    }
  }

  if (token.flags & (TokenFlag.Bold | TokenFlag.Italic)) {
    multiplier = Math.max(multiplier, settings.emphasisDelayMultiplier);
  }

  if (token.flags & TokenFlag.HeadingWord) {
    multiplier = Math.max(multiplier, settings.headingDelayMultiplier);
  }

  // Formulas take much longer to parse than words: 2x plus a quarter per symbol, max 6x
  const isMath = (token.flags & TokenFlag.Math) !== 0;
  if (isMath) {
    const symbols = Array.from(word.replace(/[.,;:!?)\]]+$/, '').replace(/^[([]+/, '')).length;
    multiplier = Math.max(multiplier, Math.min(6, 2 + 0.25 * symbols));
  }

  // Extra ms for long words and long numbers
  const cleanLen = word.replace(/[^\p{L}\p{N}]/gu, '').length;
  let extra = 0;
  if (!isMath && cleanLen > settings.longWordThreshold) {
    extra += (cleanLen - settings.longWordThreshold) * settings.longWordExtraMs;
  }

  const digitCount = (word.match(/\d/g) || []).length;
  if (digitCount > 4) {
    extra += (digitCount - 4) * 30;
  }

  // delay = base * perBase + fixed
  let perBase = multiplier;
  let fixed = extra;

  // Pre-heading and post-heading pauses
  const nextIdx = effectiveEndIdx + 1;
  if ((effectiveFlags & TokenFlag.BlockEnd) && nextIdx < tokens.length) {
    const nextToken = tokens[nextIdx];
    if (nextToken.flags & TokenFlag.HeadingWord) {
      fixed += settings.headingPauseMs;
    }
    if (token.flags & TokenFlag.HeadingWord) {
      fixed += settings.headingPauseMs;
    }
  }

  // Adaptive complexity pacing
  if (settings.adaptivePacing) {
    const complexityFactor = Number.isFinite(token.complexityFactor)
      ? token.complexityFactor
      : 1;
    const pacingMultiplier = Math.max(
      0.7,
      1 + (complexityFactor - 1) * settings.adaptivePacingStrength,
    );
    perBase *= pacingMultiplier;
    fixed *= pacingMultiplier;
  }

  // Long words read a touch slower: a share of the base interval per letter past the
  // threshold, capped. Added after adaptive pacing so the two don't compound.
  if (!isMath && cleanLen > settings.longWordThreshold && settings.longWordLetterPct > 0) {
    const pct = Math.min(
      settings.longWordMaxPct,
      (cleanLen - settings.longWordThreshold) * settings.longWordLetterPct,
    );
    perBase += pct / 100;
  }

  return { perBase, fixed };
}

/** The base interval of one word at this speed, in ms */
export function baseDelayMs(effectiveWpm: number): number {
  return 60000 / Math.max(10, effectiveWpm);
}

/**
 * Per-token delay in milliseconds (pure).
 */
export function getTokenDelayMs(
  doc: NovaDocument,
  index: number,
  settings: TimingSettings,
  effectiveWpm: number,
): number {
  const c = getTokenDelayCoefficients(doc, index, settings);
  return baseDelayMs(effectiveWpm) * c.perBase + c.fixed;
}

/**
 * Prefix sums of both delay coefficients (length `doc.tokens.length + 1`), chunk synergy
 * included: the time from token a to token b at a given speed is
 * `base * (perBase[b] - perBase[a]) + (fixed[b] - fixed[a])`. Built once per document and
 * timing settings; a speed change is O(1).
 */
export interface DelayPrefix {
  perBase: Float64Array;
  fixed: Float64Array;
}

export function buildDelayPrefix(doc: NovaDocument, settings: TimingSettings): DelayPrefix {
  const n = doc.tokens.length;
  const perBase = new Float64Array(n + 1);
  const fixed = new Float64Array(n + 1);
  const chunkSynergy =
    settings.chunkSize === 2 ? 0.92 : settings.chunkSize === 3 ? 0.87 : 1;
  for (let i = 0; i < n; i++) {
    const c = getTokenDelayCoefficients(doc, i, settings);
    perBase[i + 1] = perBase[i] + c.perBase * chunkSynergy;
    fixed[i + 1] = fixed[i] + c.fixed * chunkSynergy;
  }
  return { perBase, fixed };
}

/** Milliseconds from the start of the document to token `index` (clamped) at this speed */
export function prefixMsAt(prefix: DelayPrefix, index: number, effectiveWpm: number): number {
  const n = prefix.perBase.length - 1;
  const i = index < 0 ? 0 : index > n ? n : index;
  return baseDelayMs(effectiveWpm) * prefix.perBase[i] + prefix.fixed[i];
}

/**
 * Prefix-sum array of length `doc.tokens.length + 1` at one speed (tests, benchmarks).
 */
export function buildPrefixMsArrays(
  doc: NovaDocument,
  settings: TimingSettings,
  effectiveWpm: number,
): Float64Array {
  const prefix = buildDelayPrefix(doc, settings);
  const base = baseDelayMs(effectiveWpm);
  const out = new Float64Array(prefix.perBase.length);
  for (let i = 0; i < out.length; i++) out[i] = base * prefix.perBase[i] + prefix.fixed[i];
  return out;
}
