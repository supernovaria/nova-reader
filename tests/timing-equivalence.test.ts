import { afterEach, describe, expect, it } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import {
  buildDelayPrefix,
  buildPrefixMsArrays,
  getTokenDelayMs,
  prefixMsAt,
  TIMING_SETTING_KEYS,
  timingSettingsKey,
} from '../src/engine/timing';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { DEFAULT_SETTINGS, type NovaSettings } from '../src/shared/settings';
import { TokenFlag, type NovaDocument } from '../src/shared/types';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import * as old from './fixtures/timing-v3.5';

const MD = [
  '# Measuring the speed of reading',
  'Readers, however, slow down at commas; semicolons: and colons too. A sentence ends here.',
  'Some **bold claims** and *italic asides* follow — with an em dash, and a range 1990–2020.',
  'Long words like incomprehensibilities and interdisciplinarity, numbers like 1234567 and 3.14159.',
  'Compounds such as input/output, state-of-the-art and so—called forms (Smith et al., 2020) [12].',
  '## Methods',
  'We measured 42, 17 and 9 subjects. Each read approximately 12,000 words.',
  '- a list item with words',
  '- another item, closing.',
  '## Results',
  'The final paragraph ends the document.',
].join('\n\n');

/** A document with citations (stripped display) and a formula, so every branch is exercised */
function sampleDoc(): NovaDocument {
  const doc = assembleDocument(ingestMarkdown(MD, { title: 'Sample' }));
  const tokens = doc.tokens.map((t) => ({ ...t }));
  tokens.forEach((t, i) => {
    if (t.display === '[12].') t.flags |= TokenFlag.Citation;
    if (t.display.startsWith('(Smith') || t.display === 'al.,' || t.display === '2020)') {
      t.flags |= TokenFlag.Citation;
    }
    if (t.display === 'approximately') t.strippedDisplay = 'approx.';
    if (t.display === '3.14159.') t.flags |= TokenFlag.Math;
    if (i % 7 === 3) t.complexityFactor = 1.35;
    if (i % 11 === 5) t.complexityFactor = 0.6;
  });
  return { ...doc, tokens };
}

const combos: Partial<NovaSettings>[] = [];
for (const skipCitations of [false, true])
  for (const adaptivePacing of [false, true])
    for (const chunkSize of [1, 2, 3] as const)
      for (const longWordLetterPct of [0, 4])
        combos.push({
          skipCitations,
          adaptivePacing,
          chunkSize,
          longWordLetterPct,
          adaptivePacingStrength: adaptivePacing ? 0.8 : 0.5,
          headingPauseMs: chunkSize === 2 ? 0 : 350,
          longWordThreshold: longWordLetterPct ? 8 : 12,
        });

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));

describe('delay coefficients match the per-token delays of v3.5', () => {
  const doc = sampleDoc();

  it('the sample covers every branch', () => {
    const flags = doc.tokens.reduce((f, t) => f | t.flags, 0);
    for (const f of [TokenFlag.Bold, TokenFlag.Italic, TokenFlag.Citation, TokenFlag.Math, TokenFlag.HeadingWord, TokenFlag.BlockEnd]) {
      expect(flags & f).toBe(f);
    }
    expect(combos.length).toBe(24);
  });

  for (const patch of combos) {
    it(`same delays and totals: ${JSON.stringify(patch)}`, () => {
      const s = { ...DEFAULT_SETTINGS, ...patch };
      const prefix = buildDelayPrefix(doc, s);
      for (const wpm of [5, 120, 300, 777, 1500]) {
        let ref64 = 0;
        for (let i = 0; i < doc.tokens.length; i++) {
          const want = old.getTokenDelayMs(doc, i, s, wpm);
          expect(rel(getTokenDelayMs(doc, i, s, wpm), want)).toBeLessThan(1e-12);
          ref64 += want * (s.chunkSize === 2 ? 0.92 : s.chunkSize === 3 ? 0.87 : 1);
          expect(rel(prefixMsAt(prefix, i + 1, wpm), ref64)).toBeLessThan(1e-12);
        }
        // The old Float32 prefix agrees to its own precision
        const oldPrefix = old.buildPrefixMsArrays(doc, s, wpm);
        const newPrefix = buildPrefixMsArrays(doc, s, wpm);
        expect(newPrefix.length).toBe(oldPrefix.length);
        for (let i = 0; i < oldPrefix.length; i++) {
          expect(rel(newPrefix[i], oldPrefix[i])).toBeLessThan(1e-6);
        }
      }
    });
  }

  it('the timing key covers exactly the settings the delay reads', () => {
    const base = { ...DEFAULT_SETTINGS };
    const key = timingSettingsKey(base);
    expect(timingSettingsKey({ ...base, proseFontSize: base.proseFontSize + 3, wpm: 999 } as NovaSettings)).toBe(key);
    for (const k of TIMING_SETTING_KEYS) {
      const v = base[k];
      const changed = typeof v === 'boolean' ? !v : k === 'chunkSize' ? (v === 1 ? 2 : 1) : (v as number) + 1;
      expect(timingSettingsKey({ ...base, [k]: changed })).not.toBe(key);
    }
  });
});

describe('engine timing', () => {
  let engine: ReaderEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
    disposeSettingsStore();
  });

  it('a speed change (the ramp) gives the old totals without rebuilding; unrelated settings keep the coefficients', async () => {
    updateSettings({ ...DEFAULT_SETTINGS, ttsEnabled: false });
    engine = new ReaderEngine();
    const doc = sampleDoc();
    await engine.loadDocument(doc, 0);
    const internals = engine as unknown as { delayPrefix: { value: unknown } };
    const before = internals.delayPrefix.value;
    for (const wpm of [250, 251, 252, 400]) {
      engine.effectiveWpm.value = wpm;
      const want = old.buildPrefixMsArrays(doc, DEFAULT_SETTINGS, wpm);
      expect(rel(engine.totalMs.value, want[want.length - 1])).toBeLessThan(1e-6);
      expect(rel(engine.getRangeDurationMs(3, 20), want[20] - want[3])).toBeLessThan(1e-5);
    }
    expect(internals.delayPrefix.value).toBe(before);
    updateSettings({ proseFontSize: DEFAULT_SETTINGS.proseFontSize + 2, wpm: 333 });
    expect(internals.delayPrefix.value).toBe(before);
    updateSettings({ periodDelayMultiplier: DEFAULT_SETTINGS.periodDelayMultiplier + 0.5 });
    expect(internals.delayPrefix.value).not.toBe(before);
  });
});
