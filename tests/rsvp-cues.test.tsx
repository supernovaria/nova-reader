import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { TokenFlag, type NovaDocument, type RawIngestResult } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { setMeasureContext, shiftPivot } from '../src/ui/rsvp/cues';
import { breakCandidates, pieceShares, planLongWord, splitWord } from '../src/ui/rsvp/long-word';
import { RsvpStage } from '../src/ui/RsvpStage';

function docOf(...paragraphs: string[]): NovaDocument {
  const raw: RawIngestResult = {
    meta: { sourceType: 'markdown', title: 'Cues' },
    footnotes: {},
    blocks: paragraphs.map((text) => ({ type: 'paragraph' as const, inlines: [{ text, flags: TokenFlag.None }] })),
  };
  return assembleDocument(raw);
}

/** word → cueContext for each token of the first block */
function cuesOf(text: string): [string, string][] {
  const doc = docOf(text);
  return doc.tokens.map((t) => [t.display, (t.cueContext ?? []).join('')]);
}

describe('quote context', () => {
  const table: [string, string, [string, string][]][] = [
    [
      'curly double, across words',
      'penalize “change to the environment.” This',
      [
        ['penalize', ''],
        ['“change', ''],
        ['to', '“'],
        ['the', '“'],
        ['environment.”', '“'],
        ['This', ''],
      ],
    ],
    ['straight double, balanced', 'say "no harm" now', [['say', ''], ['"no', ''], ['harm"', '“'], ['now', '']]],
    ['straight double, unbalanced: no cue', 'a "b c d', [['a', ''], ['"b', ''], ['c', ''], ['d', '']]],
    ['curly unbalanced opener: no leak', 'a “b c d', [['a', ''], ['“b', ''], ['c', ''], ['d', '']]],
    ['stray closer ignored', 'a b” c', [['a', ''], ['b”', ''], ['c', '']]],
    ['mid-word apostrophes are ignored', 'don’t ‘90s students’ x', [['don’t', ''], ['‘90s', ''], ['students’', '‘'], ['x', '']]],
    ['straight single quotes ignored', "it's 'fine' now", [["it's", ''], ["'fine'", ''], ['now', '']]],
    ['feet and inches', 'he is 5\'10" tall and "quite" fit', [
      ['he', ''], ['is', ''], ['5\'10"', ''], ['tall', ''], ['and', ''], ['"quite"', ''], ['fit', ''],
    ]],
    ['curly single pair', 'the ‘best’ way', [['the', ''], ['‘best’', ''], ['way', '']]],
    ['quote inside parentheses', 'x (which “do no harm” means) y', [
      ['x', ''], ['(which', ''], ['“do', '('], ['no', '(“'], ['harm”', '(“'], ['means)', '('], ['y', ''],
    ]],
    ['parentheses inside a quote', '“a (b c) d” e', [
      ['“a', ''], ['(b', '“'], ['c)', '“('], ['d”', '“'], ['e', ''],
    ]],
  ];
  for (const [name, text, expected] of table) {
    it(name, () => {
      expect(cuesOf(text)).toEqual(expected);
    });
  }

  it('the ‘90s apostrophe case does not pair with a later possessive when nothing is pending', () => {
    // ‘90s opens (word start), students’ closes: an accepted false positive, kept deliberately small
    const doc = docOf('the ‘90s were the students’ years');
    expect(doc.tokens.find((t) => t.display === 'were')?.cueContext).toEqual(['‘']);
  });

  it('quotes never change paren dimming or parenContext', () => {
    const doc = docOf('a “b c” d');
    for (const t of doc.tokens) {
      expect(t.parenContext).toEqual([]);
      expect(t.parenDepth).toBe(0);
    }
  });

  it('echoes closing brackets after words inside brackets, innermost first', () => {
    const doc = docOf('x (a [b c] d) y');
    const close = Object.fromEntries(doc.tokens.map((t) => [t.display, (t.cueClose ?? []).join('')]));
    expect(close).toEqual({ x: '', '(a': ')', '[b': '])', 'c]': ')', 'd)': '', y: '' });
  });

  it('quotes reset per block', () => {
    const doc = docOf('a “b c', 'd e” f');
    expect(doc.tokens.every((t) => (t.cueContext ?? []).length === 0)).toBe(true);
  });
});

describe('long-word splitting', () => {
  it('breaks at existing hyphens, morphemes and syllables, never leaving fewer than 3 letters', () => {
    const c = breakCandidates('counterrevolutionaries');
    expect(c).toContain(7); // counter|revolutionaries
    for (const pos of c) {
      expect(pos).toBeGreaterThanOrEqual(3);
      expect('counterrevolutionaries'.length - pos).toBeGreaterThanOrEqual(3);
    }
    expect(breakCandidates('state-of-the-art')).toEqual(expect.arrayContaining([6, 9]));
    expect(breakCandidates('cats')).toEqual([]);
  });

  it('splits greedily into pieces that fit, each ending in a hyphen but the last', () => {
    const fits = (p: string) => p.length <= 10;
    const pieces = splitWord('electroencephalographically.', fits);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.slice(0, -1).every((p) => p.endsWith('-'))).toBe(true);
    expect(pieces.every(fits)).toBe(true);
    expect(pieces.map((p) => p.replace(/-$/, '')).join('')).toBe('electroencephalographically.');
    expect(pieces[pieces.length - 1].endsWith('.')).toBe(true);
  });

  it('prefers fewer pieces, then hyphens and morphemes over syllable breaks', () => {
    const fits = (p: string) => p.length <= 12;
    expect(splitWord('uncharacteristically', fits)).toEqual(['uncharac-', 'teristically']);
    expect(splitWord('electroencephalographically.', fits)[0]).toBe('electro-');
    expect(splitWord('state-of-the-art', (p) => p.length <= 9)).toEqual(['state-of-', 'the-art']);
  });

  it('shares time by letters', () => {
    const s = pieceShares(['counter-', 'revolu-', 'tionaries']);
    expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(s[2]).toBeGreaterThan(s[1]);
  });

  it('shrinks first, splits only when shrinking to the minimum is not enough', () => {
    const measure = (t: string) => ({ before: t.length * 5, after: t.length * 5 });
    expect(planLongWord('short', 100, measure, 0.9, true)).toEqual({ scale: 1, pieces: ['short'] });
    const shrunk = planLongWord('abcdefghijklmnopqrstu', 100, measure, 0.9, true); // 105 > 100, 94.5 fits
    expect(shrunk.pieces).toHaveLength(1);
    expect(shrunk.scale).toBeGreaterThanOrEqual(0.9);
    expect(shrunk.scale).toBeLessThan(1);
    const split = planLongWord('counterrevolutionaries', 60, measure, 0.9, true);
    expect(split.pieces.length).toBeGreaterThan(1);
    expect(planLongWord('counterrevolutionaries', 60, measure, 0.9, false).pieces).toHaveLength(1);
  });
});

describe('pivot offset', () => {
  it('moves the pivot by letters and clamps to the word', () => {
    // "reading": computeOrp puts the pivot on index 2 ('a')
    expect(shiftPivot('reading', 2, 1, 1)).toEqual({ orpOffset: 3, orpLength: 1 });
    expect(shiftPivot('reading', 2, 1, -2)).toEqual({ orpOffset: 0, orpLength: 1 });
    expect(shiftPivot('it', 1, 1, 2)).toEqual({ orpOffset: 1, orpLength: 1 });
    // punctuation is skipped
    expect(shiftPivot('(word)', 2, 1, -2)).toEqual({ orpOffset: 1, orpLength: 1 });
    expect(shiftPivot('word', 1, 1, 0)).toEqual({ orpOffset: 1, orpLength: 1 });
  });
});

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

describe('RSVP cue rendering', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, defaultMode: 'rsvp', rsvpCueOpacity: 0.3 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
  });

  afterEach(async () => {
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    setMeasureContext(undefined);
    await resetDbConnectionForTest();
  });

  const at = async (doc: NovaDocument, word: string) => {
    const tok = doc.tokens.find((t) => t.display === word);
    if (!tok) throw new Error(`no token ${word}`);
    engine.seekToToken(tok.index);
    await flushUi();
  };

  it('shows a small quote cue on later quoted words, undimmed, and none on the first', async () => {
    const doc = docOf('it seems natural to penalize “change to the environment.” This idea');
    await engine.loadDocument(doc, 0);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await at(doc, '“change');
    expect(container.querySelector('.nova-rsvp-quote-cue')).toBeNull();
    await at(doc, 'the');
    const cue = container.querySelector<HTMLElement>('.nova-rsvp-quote-cue');
    expect(cue?.textContent).toBe('“');
    expect(container.querySelector<HTMLElement>('.nova-word-before')!.style.opacity).toBe('');
    // lifted (fallback lift without canvas metrics)
    expect(parseFloat(cue!.style.top)).toBeLessThan(0);
    const stage = container.querySelector<HTMLElement>('.nova-rsvp-stage')!;
    expect(stage.style.getPropertyValue('--nova-rsvp-cue-opacity')).toBe('0.3');
  });

  it('paren words get the open cue before and the matching close cue after', async () => {
    const doc = docOf('x (which some call it) y');
    await engine.loadDocument(doc, 0);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await at(doc, 'some');
    const before = container.querySelector('.nova-word-before-cell .nova-rsvp-paren-cue');
    const after = container.querySelector('.nova-word-after .nova-rsvp-paren-cue');
    expect(before?.textContent).toBe('(');
    expect(after?.textContent).toBe(')');
    await at(doc, 'it)');
    expect(container.querySelector('.nova-word-after .nova-rsvp-paren-cue')).toBeNull();
  });

  it('heading words are bold, or semibold when set; with a ## marker', async () => {
    const raw: RawIngestResult = {
      meta: { sourceType: 'markdown', title: 'H' },
      footnotes: {},
      blocks: [
        { type: 'heading', level: 1, inlines: [{ text: 'Top', flags: TokenFlag.None }] },
        { type: 'paragraph', inlines: [{ text: 'Intro words.', flags: TokenFlag.None }] },
        { type: 'heading', level: 2, inlines: [{ text: 'Side Effects', flags: TokenFlag.None }] },
        { type: 'paragraph', inlines: [{ text: 'Body text.', flags: TokenFlag.None }] },
        { type: 'heading', level: 6, inlines: [{ text: 'Deepest', flags: TokenFlag.None }] },
        { type: 'paragraph', inlines: [{ text: 'Tail words.', flags: TokenFlag.None }] },
      ],
    };
    const doc = assembleDocument(raw);
    await engine.loadDocument(doc, 0);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await at(doc, 'Side');
    expect(container.querySelector('.nova-rsvp-heading-badge')?.textContent).toBe('##');
    expect(container.querySelector<HTMLElement>('.nova-word-orp')!.style.fontWeight).toBe('700');
    updateSettings({ rsvpHeadingWeight: 'semibold' });
    await flushUi();
    expect(container.querySelector<HTMLElement>('.nova-word-orp')!.style.fontWeight).toBe('600');
    await at(doc, 'Body');
    expect(container.querySelector<HTMLElement>('.nova-word-orp')!.style.fontWeight).toBe('');
    // Levels are relative to the document: h1, h2, h6 present -> #, ##, ###
    await at(doc, 'Deepest');
    expect(container.querySelector('.nova-rsvp-heading-badge')?.textContent).toBe('###');
  });

  it('pivot offset moves the red letter', async () => {
    const doc = docOf('reading carefully');
    await engine.loadDocument(doc, 0);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await at(doc, 'reading');
    expect(container.querySelector('.nova-word-orp')?.textContent).toBe('a');
    updateSettings({ rsvpPivotOffset: 1 });
    await flushUi();
    expect(container.querySelector('.nova-word-orp')?.textContent).toBe('d');
    expect(container.querySelector('.nova-word-before')?.textContent).toBe('rea');
  });
});
