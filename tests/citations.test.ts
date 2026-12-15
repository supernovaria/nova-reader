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

  it('marks Vancouver parenthetical numbers, APA/Harvard, and MLA citations', () => {
    const tokens = makeTokens(
      'Studies (1, 2) and (Christiano, 2024; Wu et al., 2021, pp. 4–9) plus (Smith 42) agree.',
    );
    const cited = tokens.filter((t) => (t.flags & TokenFlag.Citation) !== 0).map((t) => t.display);
    expect(cited).toEqual([
      '(1,',
      '2)',
      '(Christiano,',
      '2024;',
      'Wu',
      'et',
      'al.,',
      '2021,',
      'pp.\u00A04',
      '–',
      '9)',
      '(Smith',
      '42)',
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
});
