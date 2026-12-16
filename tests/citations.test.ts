import { describe, expect, it } from 'vitest';
import { markCitations } from '../src/ingestion/citations';
import { tokenizeInlines } from '../src/ingestion/tokenizer';
import { TokenFlag, type InlineSpan, type Token } from '../src/shared/types';

function makeTokens(text: string, extra?: InlineSpan[]): Token[] {
  const spans: InlineSpan[] = extra ?? [{ text, flags: TokenFlag.None }];
  const { tokens } = tokenizeInlines(spans, 0, -1, false, 0, 0);
  markCitations(tokens);
  return tokens;
}

describe('markCitations', () => {
  it('marks IEEE bracketed numeric citations and ranges', () => {
    const tokens = makeTokens('Transformers [1] and attention [1, 2] or [1–4] work well.');
    const cited = tokens.filter((t) => (t.flags & TokenFlag.Citation) !== 0).map((t) => t.display);
    expect(cited).toEqual(['[1]', '[1,', '2]', '[1', '–', '4]']);
  });

  it('marks BibTeX keys and bracketed author-year citations', () => {
    const tokens = makeTokens('Prior work [VSP+17, BMR+20] and [Christiano, 2024; Wu et al., 2021] shows gains.');
    const cited = tokens.filter((t) => (t.flags & TokenFlag.Citation) !== 0).map((t) => t.display);
    expect(cited).toEqual([
      '[VSP+17,',
      'BMR+20]',
      '[Christiano,',
      '2024;',
      'Wu',
      'et',
      'al.,',
      '2021]',
    ]);
  });

  it('marks APA/Harvard citations; leaves bare parenthetical numbers and MLA author-page alone', () => {
    const tokens = makeTokens(
      'Studies (1, 2) and (Christiano, 2024; Wu et al., 2021, pp. 4–9) plus (Smith 42) agree.',
    );
    const cited = tokens.filter((t) => (t.flags & TokenFlag.Citation) !== 0).map((t) => t.display);
    expect(cited).toEqual([
      '(Christiano,',
      '2024;',
      'Wu',
      'et',
      'al.,',
      '2021,',
      'pp.\u00A04',
      '–',
      '9)',
    ]);
  });

  it('marks narrative year-only citations after an author, while ignoring non-author years', () => {
    const tokens = makeTokens('Wu et al. (2021) and Christiano (2024) noted the treaty (1999) in (2024).');
    const cited = tokens.filter((t) => (t.flags & TokenFlag.Citation) !== 0).map((t) => t.display);
    expect(cited).toEqual(['(2021)', '(2024)']);
  });

  it('handles attached citations by populating strippedDisplay and stripped ORP', () => {
    const tokens = makeTokens('These results[1]. And multi[1, 2].');
    expect(tokens[1].display).toBe('results[1].');
    expect(tokens[1].flags & TokenFlag.Citation).toBe(0);
    expect(tokens[1].strippedDisplay).toBe('results.');
    expect(tokens[1].strippedOrpOffset).toBe(2);
    expect(tokens[1].strippedOrpLength).toBe(1);

    expect(tokens[3].display).toBe('multi[1,');
    expect(tokens[3].strippedDisplay).toBe('multi.');
    expect(tokens[3].flags & TokenFlag.Citation).toBe(0);
    expect(tokens[3].flags & TokenFlag.SentenceEnd).toBe(TokenFlag.SentenceEnd);
    expect(tokens[4].display).toBe('2].');
    expect(tokens[4].flags & TokenFlag.Citation).toBe(TokenFlag.Citation);
  });

  it('marks standalone superscript footnote/citation tokens', () => {
    const tokens = makeTokens('', [
      { text: 'First claim.', flags: TokenFlag.None },
      { text: ' ', flags: TokenFlag.None },
      { text: '[1]', flags: TokenFlag.Sup, footnoteId: 'fn-1' },
    ]);
    expect(tokens[1].flags & TokenFlag.Citation).toBe(0);
    expect(tokens[2].flags & TokenFlag.Citation).toBe(TokenFlag.Citation);
  });

  /** Text that hiding citations would remove: citation tokens, and citations cut out of a word */
  function hiddenParts(tokens: Token[]): string[] {
    const parts: string[] = [];
    for (const t of tokens) {
      if (t.flags & TokenFlag.Citation) parts.push(t.display);
      else if (t.strippedDisplay !== null && t.strippedDisplay !== t.display) parts.push(t.display);
    }
    return parts;
  }

  const sup = (base: string, mark: string, rest = ' follows.'): InlineSpan[] => [
    { text: base, flags: TokenFlag.None },
    { text: mark, flags: TokenFlag.Sup },
    { text: rest, flags: TokenFlag.None },
  ];

  it.each<[string, string | InlineSpan[]]>([
    ['[0, 1] interval', 'Values on the interval [0, 1] are fine.'],
    ['[64, 64] shape', 'Images of shape [64, 64] are used.'],
    ['[3/4] fraction', 'Roughly [3/4] of them agree.'],
    ['[5–2] backwards range', 'The slice [5–2] is empty.'],
    ['bracket after an operator', 'We sample x ∈ [1, 5] and set y = [2, 3] here.'],
    ['(1, 2) tuple', 'The point (1, 2) lies inside.'],
    ['(10, 20) pair', 'Layers of size (10, 20) work.'],
    ['(3-5) range', 'Equations (3-5) show this.'],
    ['x[3] index', 'Here x[3] is the fourth entry.'],
    ['arr[0] index', 'Then arr[0] is read first.'],
    ['camelCase index', 'Then myList[2] is read.'],
    ['identifier with digit', 'Then layer2[1] is read.'],
    ['index inside code', [
      { text: 'Call ', flags: TokenFlag.None },
      { text: 'values[12]', flags: TokenFlag.Code },
      { text: ' next.', flags: TokenFlag.None },
    ]],
    ['(Claude 3)', 'A newer model (Claude 3) was used.'],
    ['(Llama 2)', 'An open model (Llama 2) was used.'],
    ['(GPT 4)', 'The baseline (GPT 4) is strong.'],
    ['(Windows 11)', 'On the desktop (Windows 11) it runs.'],
    ['(ICML 2019)', 'Presented at a venue (ICML 2019) first.'],
    ['(New York 2020)', 'At the workshop (New York 2020) we met.'],
    ['m² exponent', sup('An area of 5 m', '2')],
    ['cm² exponent', sup('An area of 5 cm', '2')],
    ['10⁶ exponent', sup('About 10', '6')],
    ['x² exponent', sup('Then x', '2')],
    ['kHz² unit', sup('Power per kHz', '2')],
    ['standalone exponent after a digit', sup('About 10 ', '6')],
  ])('keeps real text visible: %s', (_name, input) => {
    const tokens = typeof input === 'string' ? makeTokens(input) : makeTokens('', input);
    expect(hiddenParts(tokens)).toEqual([]);
  });

  it.each<[string, string | InlineSpan[], string[]]>([
    ['[1]', 'Transformers [1] work.', ['[1]']],
    ['[1, 2]', 'Attention [1, 2] works.', ['[1,', '2]']],
    ['[1–4]', 'Attention [1–4] works.', ['[1', '–', '4]']],
    ['[12, 5] unsorted', 'Attention [12, 5] works.', ['[12,', '5]']],
    ['[VSP+17]', 'Attention [VSP+17] works.', ['[VSP+17]']],
    ['(Smith, 2020)', 'It works (Smith, 2020) well.', ['(Smith,', '2020)']],
    [
      '(Smith et al., 2020; Jones, 2019)',
      'It works (Smith et al., 2020; Jones, 2019) well.',
      ['(Smith', 'et', 'al.,', '2020;', 'Jones,', '2019)'],
    ],
    ['(Smith et al. 2020)', 'It works (Smith et al. 2020) well.', ['(Smith', 'et', 'al.', '2020)']],
    ['(Smith 2020; Jones 2019)', 'It works (Smith 2020; Jones 2019) well.', ['(Smith', '2020;', 'Jones', '2019)']],
    ['Author (2024)', 'As Christiano (2024) noted.', ['(2024)']],
    ['word[12]', 'These results[12] hold.', ['results[12]']],
    ['word.[3]', 'These results.[3] Next.', ['results.[3]']],
    ['superscript after a word', sup('First claim', '1'), ['claim1']],
    ['superscript after punctuation', sup('First claim.', '2', ' Next one.'), ['claim.2']],
    ['superscript list after a word', sup('First claim', '1,2'), ['claim1,2']],
    ['bracketed superscript after a symbol', sup('Then x', '[3]'), ['x[3]']],
    ['standalone superscript after a word', sup('First claim ', '4'), ['4']],
  ])('still hides citations: %s', (_name, input, expected) => {
    const tokens = typeof input === 'string' ? makeTokens(input) : makeTokens('', input);
    expect(hiddenParts(tokens)).toEqual(expected);
  });
});
