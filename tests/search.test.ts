import { afterEach, describe, expect, it } from 'vitest';
import { buildReferenceIndex, lookupCitation } from '../src/engine/references';
import { assembleDocument } from '../src/ingestion/assemble';
import { foldText } from '../src/search/fold';
import { buildSearchIndex } from '../src/search/search-index';
import { locateTextInDoc } from '../src/shared/locate-text';
import type { InlineSpan, NovaDocument, RawBlock } from '../src/shared/types';
import { closeSearch, searchMarks, searchState, selectSearchHit, setSearchResults, stepSearch } from '../src/ui/search/search-state';

const t = (text: string, extra: Partial<InlineSpan> = {}): InlineSpan => ({ text, flags: 0, ...extra });
const p = (...inlines: InlineSpan[]): RawBlock => ({ type: 'paragraph', inlines });
const h = (level: 1 | 2 | 3, text: string): RawBlock => ({ type: 'heading', level, inlines: [t(text)] });
const li = (text: string, index: number, ordered = true): RawBlock => ({
  type: 'list-item',
  ordered,
  index,
  depth: 0,
  inlines: [t(text)],
});

function buildDoc(blocks: RawBlock[], footnotes: NovaDocument['footnotes'] = {}): NovaDocument {
  return assembleDocument({ meta: { sourceType: 'webpage', title: 'Fixture' }, blocks, footnotes });
}

function paperDoc(): NovaDocument {
  return buildDoc(
    [
      h(1, 'Avoiding Side Effects'),
      p(t('An agent with a narrow goal causes side effects in its environment.')),
      p(t('A naïve agent'), t('1', { flags: 16, footnoteId: 'fn1' }), t(' ignores the vase; the side-effect is a broken vase.')),
      h(2, 'Experiments'),
      { type: 'figure', src: 'fig.png', alt: '', captionText: 'Figure 2: The broken vase penalty over time.' },
      { type: 'table', headers: ['Method', 'Side effect rate'], rows: [['Baseline', '0.42']] },
      { type: 'code-block', language: 'py', code: 'penalty = impact(side_effect)' },
      p(t('We measure the ﬁnal impact of each policy, as in prior work [2, 3].')),
      h(2, 'References'),
      li('[1] Martin Abadi et al. “Deep Learning with Differential Privacy”, 2016', 1),
      li('[2] Pieter Abbeel and Andrew Y Ng. Exploration and apprenticeship learning, 2005', 2),
      li('[3] Dario Amodei, Chris Olah. Concrete Problems in AI Safety, 2016', 3),
    ],
    { fn1: { id: 'fn1', label: '1', text: 'Naïve here means it has no model of side effects.' } },
  );
}

describe('folding', () => {
  it('folds case, diacritics, ligatures, quotes, dashes and spaces', () => {
    expect(foldText('Naïve')).toBe('naive');
    expect(foldText('ﬁnal')).toBe('final');
    expect(foldText('“change”')).toBe('"change"');
    expect(foldText('side-effect')).toBe('side effect');
    expect(foldText('side — effect')).toBe('side effect');
    expect(foldText('  a­b   c ')).toBe('ab c');
    expect(foldText('Naïve', true)).toBe('Naive');
  });
});

describe('search index', () => {
  it('matches phrases across tokens, and hyphenated and spaced forms find each other', () => {
    const doc = paperDoc();
    const index = buildSearchIndex(doc);
    const hits = index.search('side effect');
    const text = hits.filter((x) => x.kind === 'text');
    // The heading, "side effects" (paragraph 1), "side-effect" (paragraph 2)
    expect(text.length).toBe(3);
    expect(text[1].endToken).toBeGreaterThan(text[1].startToken);
    expect(doc.tokens[text[1].startToken].display.toLowerCase()).toBe('side');
    expect(text[2].snippet.match.toLowerCase()).toBe('side-effect');
    expect(index.search('side-effect').filter((x) => x.kind === 'text').length).toBe(3);
  });

  it('ignores diacritics and ligatures', () => {
    const doc = paperDoc();
    expect(buildSearchIndex(doc).search('naive agent').length).toBe(1);
    expect(buildSearchIndex(doc).search('final impact').length).toBe(1);
  });

  it('finds captions, tables, code and footnotes on their own tokens', () => {
    const doc = paperDoc();
    const hits = buildSearchIndex(doc).search('vase');
    const kinds = hits.map((x) => x.kind);
    expect(kinds).toContain('caption');
    expect(kinds.filter((k) => k === 'text').length).toBe(2);

    const table = buildSearchIndex(doc).search('side effect rate');
    expect(table.map((x) => x.kind)).toEqual(['table']);
    const tableBlock = doc.blocks.find((b) => b.type === 'table')!;
    expect(table[0].startToken).toBe((tableBlock as { tokenIndex: number }).tokenIndex);
    expect(table[0].blockId).toBe(tableBlock.id);

    expect(buildSearchIndex(doc).search('impact(side').map((x) => x.kind)).toEqual(['code']);

    const note = buildSearchIndex(doc).search('has no model');
    expect(note.map((x) => x.kind)).toEqual(['footnote']);
    expect(doc.tokens[note[0].startToken].footnoteId).toBe('fn1');
  });

  it('returns hits in document order with section titles, snippets and positions', () => {
    const doc = paperDoc();
    const hits = buildSearchIndex(doc).search('vase');
    const starts = hits.map((x) => x.startToken);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(hits.map((x) => x.id)).toEqual(hits.map((_, i) => i));
    const caption = hits.find((x) => x.kind === 'caption')!;
    expect(caption.sectionTitle).toBe('Experiments');
    expect(caption.snippet.match).toBe('vase');
    expect(caption.snippet.before).toContain('broken');
    expect(caption.ratio).toBeGreaterThan(0);
    expect(caption.ratio).toBeLessThan(1);
  });

  it('whole word and case-sensitive options', () => {
    const doc = paperDoc();
    const index = buildSearchIndex(doc);
    expect(index.search('effect', { wholeWord: true }).filter((x) => x.kind === 'text').length).toBe(1);
    expect(index.search('Experiments', { caseSensitive: true }).length).toBe(1);
    expect(index.search('experiments', { caseSensitive: true }).length).toBe(0);
  });

  it('marks hits inside collapsed ranges as hidden', () => {
    const doc = paperDoc();
    const refs = doc.headings.find((x) => x.title === 'References')!;
    const hits = buildSearchIndex(doc).search('2016', {
      hiddenRanges: [{ startToken: refs.startToken, endToken: doc.tokens.length }],
    });
    expect(hits.length).toBe(2);
    expect(hits.every((x) => x.hidden)).toBe(true);
    expect(buildSearchIndex(doc).search('2016').every((x) => !x.hidden)).toBe(true);
  });

  it('is built once per document and honours the limit', () => {
    const doc = paperDoc();
    expect(buildSearchIndex(doc)).toBe(buildSearchIndex(doc));
    expect(buildSearchIndex(doc).search('e', { limit: 3 }).length).toBe(3);
    expect(buildSearchIndex(doc).search('   ')).toEqual([]);
  });
});

describe('reference list', () => {
  it('indexes printed labels and first author + year', () => {
    const doc = paperDoc();
    const index = buildReferenceIndex(doc);
    expect(index.get('1')?.text).toMatch(/^Martin Abadi/);
    expect(index.get('abadi:2016')?.label).toBe('1');
    expect(index.get('abbeel:2005')?.label).toBe('2');
    expect(index.get('amodei:2016')?.label).toBe('3');
  });

  it('looks up numeric lists, ranges and author-year citations', () => {
    const doc = paperDoc();
    expect(lookupCitation(doc, '[2, 3]').map((e) => e.label)).toEqual(['2', '3']);
    expect(lookupCitation(doc, '[1–3]').map((e) => e.label)).toEqual(['1', '2', '3']);
    expect(lookupCitation(doc, '(Amodei et al., 2016; Abbeel and Ng, 2005)').map((e) => e.label)).toEqual(['3', '2']);
    expect(lookupCitation(doc, '(see Abadi 2016)').map((e) => e.label)).toEqual(['1']);
    expect(lookupCitation(doc, '[9]')).toEqual([]);
    const entry = lookupCitation(doc, '[3]')[0];
    expect(doc.tokens[entry.token].display).toBe('[3]');
  });

  it('numbers unlabelled entries by position', () => {
    const doc = buildDoc([
      h(1, 'Paper'),
      p(t('Text [2].')),
      h(2, 'Bibliography'),
      li('Ada Lovelace. Notes on the Analytical Engine, 1843', 1, false),
      li('Alan Turing. Computing Machinery and Intelligence, 1950', 2, false),
    ]);
    expect(lookupCitation(doc, '[2]')[0]?.text).toMatch(/^Alan Turing/);
    expect(lookupCitation(doc, '(Turing, 1950)')[0]?.label).toBe('2');
  });

  it('is empty without a reference section', () => {
    const doc = buildDoc([h(1, 'Essay'), p(t('No references here [1].'))]);
    expect(buildReferenceIndex(doc).size).toBe(0);
    expect(lookupCitation(doc, '[1]')).toEqual([]);
  });
});

describe('locating page text in the document', () => {
  it('finds a passage, picks the right occurrence by context, and falls back to the first words', () => {
    const doc = paperDoc();
    const at = locateTextInDoc(doc, { text: 'a broken vase' });
    expect(at).not.toBeNull();
    expect(doc.tokens[at!].display).toBe('a');

    const second = locateTextInDoc(doc, { text: 'vase', before: 'the side-effect is a broken ' });
    expect(doc.tokens[second!].display).toMatch(/^vase/);
    expect(second).toBeGreaterThan(locateTextInDoc(doc, { text: 'vase', before: 'ignores the ' })!);

    const loose = locateTextInDoc(doc, {
      text: 'We measure the final impact of each policy, as in prior work, with some page-only extra words',
    });
    expect(doc.tokens[loose!].display).toBe('We');
    expect(locateTextInDoc(doc, { text: 'nothing like this anywhere' })).toBeNull();
  });
});

describe('search state', () => {
  afterEach(() => {
    closeSearch();
    setSearchResults('', [], -1);
  });

  it('steps with wrap-around, opens when closed, and exposes progress marks only while open', () => {
    const doc = paperDoc();
    const hits = buildSearchIndex(doc).search('vase');
    stepSearch(1);
    expect(searchState.value.open).toBe(true);
    setSearchResults('vase', hits, 0);
    expect(searchState.value.revealKind).toBe('preview');
    stepSearch(-1);
    expect(searchState.value.active).toBe(hits.length - 1);
    expect(searchState.value.revealKind).toBe('commit');
    stepSearch(1);
    expect(searchState.value.active).toBe(0);
    selectSearchHit(1);
    expect(searchState.value.active).toBe(1);
    expect(searchMarks.value.ratios.length).toBe(hits.length);
    expect(searchMarks.value.active).toBe(hits[1].ratio);
    closeSearch();
    expect(searchMarks.value.ratios).toEqual([]);
  });
});
