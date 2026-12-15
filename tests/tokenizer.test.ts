import { describe, expect, it } from 'vitest';
import { computeOrp, tokenizeInlines } from '../src/ingestion/tokenizer';
import { TokenFlag } from '../src/shared/types';

describe('computeOrp', () => {
  it('computes ORP for standard word lengths', () => {
    expect(computeOrp('a')).toEqual({ orpOffset: 0, orpLength: 1 });
    expect(computeOrp('to')).toEqual({ orpOffset: 1, orpLength: 1 });
    expect(computeOrp('words')).toEqual({ orpOffset: 1, orpLength: 1 });
    expect(computeOrp('reading')).toEqual({ orpOffset: 2, orpLength: 1 });
    expect(computeOrp('understand')).toEqual({ orpOffset: 3, orpLength: 1 });
    expect(computeOrp('characteristically')).toEqual({ orpOffset: 4, orpLength: 1 });
  });

  it('skips leading punctuation when locating the ORP grapheme', () => {
    // '"hello' -> 5 alnum chars -> index 1 ('e') at UTF-16 offset 2
    expect(computeOrp('"hello')).toEqual({ orpOffset: 2, orpLength: 1 });
    expect(computeOrp('(a)')).toEqual({ orpOffset: 1, orpLength: 1 });
  });

  it('handles emoji surrogate pairs without splitting UTF-16 code units', () => {
    // '🚀' (2 code units) + 'word' (4 alnum -> target index 1 = 'o' at UTF-16 offset 3)
    const res = computeOrp('🚀word');
    expect(res).toEqual({ orpOffset: 3, orpLength: 1 });
    expect('🚀word'.slice(res.orpOffset, res.orpOffset + res.orpLength)).toBe('o');

    // Emoji-only token stays intact as a single surrogate pair
    expect(computeOrp('👍')).toEqual({ orpOffset: 0, orpLength: 2 });
  });

  it('handles combining diacritics and CJK graphemes safely', () => {
    // Decomposed 'e\u0301' is 1 grapheme of 2 UTF-16 code units
    expect(computeOrp('e\u0301')).toEqual({ orpOffset: 0, orpLength: 2 });

    // 'e\u0301clair' has 6 alnum graphemes -> target index 2 ('l') at UTF-16 offset 3
    const eclair = 'e\u0301clair';
    const res = computeOrp(eclair);
    expect(res).toEqual({ orpOffset: 3, orpLength: 1 });
    expect(eclair.slice(res.orpOffset, res.orpOffset + res.orpLength)).toBe('l');

    // CJK: 6 alnum graphemes -> index 2 ('語')
    expect(computeOrp('日本語テスト')).toEqual({ orpOffset: 2, orpLength: 1 });
  });
});

describe('tokenizeInlines', () => {
  it('merges adjacent inline spans within a word without inserting spaces and keeps dominant flags', () => {
    const { tokens } = tokenizeInlines(
      [
        { text: 'bold', flags: TokenFlag.Bold },
        { text: 's', flags: TokenFlag.None },
        { text: ' and ', flags: TokenFlag.None },
        { text: 'plain', flags: TokenFlag.None },
      ],
      0,
      -1,
      false,
      0,
      0,
    );

    expect(tokens.map((t) => t.display)).toEqual(['bolds', 'and', 'plain']);
    expect(tokens[0].flags & TokenFlag.Bold).toBe(TokenFlag.Bold);
    expect(tokens[1].flags & TokenFlag.Bold).toBe(0);
  });

  it('splits around em-dashes and en-dashes', () => {
    const { tokens } = tokenizeInlines(
      [{ text: 'predictions—but 2020–2024', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );
    expect(tokens.map((t) => t.display)).toEqual(['predictions', '—', 'but', '2020', '–', '2024']);
    expect(tokens[1].flags & TokenFlag.ClauseEnd).toBe(TokenFlag.ClauseEnd);
  });

  it('splits long hyphenated and slash compound words (> 14 graphemes) with continuation markers', () => {
    const { tokens } = tokenizeInlines(
      [{ text: 'performance-and-evaluation input/output/processing short-word', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );

    expect(tokens.map((t) => t.display)).toEqual([
      'performance-',
      'and-',
      'evaluation',
      'input/',
      'output/',
      'processing',
      'short-word',
    ]);
    expect(tokens.map((t) => t.continuation)).toEqual([null, '-', '-', null, '/', '/', null]);
  });

  it('compacts long bare URLs outside Code while preserving linkUrl and raw', () => {
    const url = 'https://www.example.com/articles/deep-dive-into-rsvp.';
    const { tokens } = tokenizeInlines(
      [
        { text: url + ' ', flags: TokenFlag.None },
        { text: 'https://www.example.com/code/path-must-not-compact', flags: TokenFlag.Code },
      ],
      0,
      -1,
      false,
      0,
      0,
    );

    expect(tokens[0].raw).toBe(url);
    expect(tokens[0].display).toBe('🔗 example.com….');
    expect(tokens[0].linkUrl).toBe('https://www.example.com/articles/deep-dive-into-rsvp');

    expect(tokens[1].display).toBe('https://www.example.com/code/path-must-not-compact');
  });

  it('binds numbers with SHORT_UNITS and UNIT_PREFIX_LABELS with NBSP when <= 10 graphemes', () => {
    const { tokens } = tokenizeInlines(
      [{ text: 'Latency 150 ms, accuracy 99.9 %, cost $4.2 B in Fig. 3 and Eq. 12.', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );

    expect(tokens.map((t) => t.display)).toEqual([
      'Latency',
      '150\u00A0ms,',
      'accuracy',
      '99.9\u00A0%,',
      'cost',
      '$4.2\u00A0B',
      'in',
      'Fig.\u00A03',
      'and',
      'Eq.\u00A012.',
    ]);
    expect(tokens[1].flags & TokenFlag.ClauseEnd).toBe(TokenFlag.ClauseEnd);
    expect(tokens[9].flags & TokenFlag.SentenceEnd).toBe(TokenFlag.SentenceEnd);
  });

  it('does not bind numbers and units across different link/code states or > 10 graphemes', () => {
    const { tokens } = tokenizeInlines(
      [
        { text: '150', flags: TokenFlag.Code },
        { text: ' ms ', flags: TokenFlag.None },
        { text: '12345678 ms', flags: TokenFlag.None },
      ],
      0,
      -1,
      false,
      0,
      0,
    );

    expect(tokens.map((t) => t.display)).toEqual(['150', 'ms', '12345678', 'ms']);
  });

  it('avoids false sentence ends on abbreviations and advances sentenceId properly', () => {
    const { tokens, nextSentenceId } = tokenizeInlines(
      [{ text: 'Dr. Smith visited U.S. labs, e.g. MIT. Then he left!', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );

    const sentEnds = tokens.filter((t) => (t.flags & TokenFlag.SentenceEnd) !== 0).map((t) => t.display);
    expect(sentEnds).toEqual(['MIT.', 'left!']);
    expect(tokens[0].sentenceId).toBe(0); // Dr.
    expect(tokens[6].sentenceId).toBe(0); // MIT.
    expect(tokens[7].sentenceId).toBe(1); // Then
    expect(nextSentenceId).toBe(2);
  });

  it('sets HeadingWord when isHeading is true and strips attached Sup footnote digits', () => {
    const { tokens } = tokenizeInlines(
      [
        { text: 'Main', flags: TokenFlag.None },
        { text: ' ', flags: TokenFlag.None },
        { text: 'claim', flags: TokenFlag.None },
        { text: '1', flags: TokenFlag.Sup, footnoteId: 'fn-1' },
        { text: '.', flags: TokenFlag.None },
      ],
      1,
      0,
      true,
      5,
      3,
    );

    expect(tokens).toHaveLength(2);
    expect(tokens[0].index).toBe(5);
    expect(tokens[0].flags & TokenFlag.HeadingWord).toBe(TokenFlag.HeadingWord);
    expect(tokens[1].strippedDisplay).toBe('claim.');
    expect(tokens[1].footnoteId).toBe('fn-1');
  });
});
