import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { countGraphemes, isSingleUnitText, segmentGraphemes, setGraphemeFastPathForTests } from '../src/shared/graphemes';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const reference = (text: string) => [...segmenter.segment(text)].map((s) => ({ segment: s.segment, index: s.index }));

/** Small seeded LCG so failures reproduce */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32;
}

afterEach(() => setGraphemeFastPathForTests(true));

// CPU-bound checks: generous timeout so a loaded full run (or CI) doesn't flake
describe('shared grapheme helper', { timeout: 30_000 }, () => {
  it('accepts exactly the verified ranges', () => {
    const ranges: Array<[number, number]> = [
      [0x20, 0x7e],
      [0xa0, 0x2ff],
      [0x370, 0x482],
      [0x48a, 0x52f],
      [0x2010, 0x2027],
      [0x2030, 0x205e],
    ];
    const inRanges = (c: number) => ranges.some(([a, b]) => c >= a && c <= b);
    for (let c = 0; c < 0x10000; c++) {
      expect(isSingleUnitText(String.fromCharCode(c)), c.toString(16)).toBe(inRanges(c));
    }
    // Neighbours that join with what precedes them or are controls
    for (const t of ['a\r\nb', 'e\u0301', 'Ж\u0483', 'x\u200dy', 'a\u2028b', 'a\u205fb', 'a\tb', '👍']) {
      expect(isSingleUnitText(t), JSON.stringify(t)).toBe(false);
    }
  });

  // The full 1,215² check (0 differ) ran in Node 26 / ICU 78 and Chromium; here a stride keeps it fast
  it('pairs of code units in the fast set are two graphemes for Intl.Segmenter', () => {
    const set: number[] = [];
    for (let c = 0; c < 0x10000; c++) if (isSingleUnitText(String.fromCharCode(c))) set.push(c);
    expect(set.length).toBe(1215);
    let bad = 0;
    for (const a of set) {
      for (let k = a % 17; k < set.length; k += 17) {
        const b = set[k];
        let n = 0;
        for (const _ of segmenter.segment(String.fromCharCode(a, b))) n++;
        if (n !== 2) bad++;
      }
    }
    expect(bad).toBe(0);
  }, 20_000);

  it('matches Intl.Segmenter on random mixed strings (seeded)', () => {
    const pool = [
      'a', 'Z', '7', ' ', '\u00a0', '.', '\u2019', '\u201c', '\u2014', '\u2026', 'é', 'ß', 'e\u0301', '\u0301', '\u0308',
      '\r\n', '\r', '\n', '\t', '👍', '👍🏽', '👨‍👩‍👧', '\u200d', '🇩🇪', '🇫🇷', '\ud83c\udde9', 'Ж', 'щ', '\u0483',
      'λ', 'ά', 'Ω', '\u00ad', '\u2028', '中', '한', '\u1100\u1161', '\u0915\u094d\u0937', '𝔸', '\ud800', '©', '\ufe0f',
    ];
    const next = rng(20261219);
    for (let i = 0; i < 5000; i++) {
      let text = '';
      const len = Math.floor(next() * 14);
      for (let j = 0; j < len; j++) text += pool[Math.floor(next() * pool.length)];
      const expected = reference(text);
      expect(segmentGraphemes(text), JSON.stringify(text)).toEqual(expected);
      expect(countGraphemes(text), JSON.stringify(text)).toBe(expected.length);
    }
  });

  it('matches Intl.Segmenter on long strings drawn from the fast set (seeded)', () => {
    const set: number[] = [];
    for (let c = 0; c < 0x10000; c++) if (isSingleUnitText(String.fromCharCode(c))) set.push(c);
    const next = rng(42);
    for (let i = 0; i < 2000; i++) {
      let text = '';
      const len = 1 + Math.floor(next() * 40);
      for (let j = 0; j < len; j++) text += String.fromCharCode(set[Math.floor(next() * set.length)]);
      expect(countGraphemes(text)).toBe(reference(text).length);
    }
  });

  it('assembleDocument output is identical with and without the fast path on the fixtures', () => {
    const fixtures: Array<[string, string]> = [
      ['arxiv-2407.04622.html', 'https://arxiv.org/html/2407.04622'],
      ['blog-greatwork.html', 'https://paulgraham.com/greatwork.html'],
    ];
    for (const [name, url] of fixtures) {
      const html = readFileSync(resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
      const raw = ingestHtml(html, { url, sourceType: 'webpage' });
      const assemble = (fast: boolean) => {
        setGraphemeFastPathForTests(fast);
        const doc = assembleDocument(structuredClone(raw));
        doc.meta.createdAt = 0;
        return JSON.stringify(doc);
      };
      const slow = assemble(false);
      const fast = assemble(true);
      expect(fast.length, name).toBeGreaterThan(10_000);
      expect(fast === slow, name).toBe(true);
    }
  });
});
