import { describe, expect, it } from 'vitest';
import { assembleDocument } from '../src/ingestion/assemble';
import { buildPhraseChunks, scoreComplexity } from '../src/ingestion/complexity';
import { tokenizeInlines } from '../src/ingestion/tokenizer';
import { TokenFlag, type RawIngestResult } from '../src/shared/types';

describe('scoreComplexity', () => {
  it('assigns 0.90 to unpunctuated function words and boosts dense technical tokens', () => {
    const { tokens } = tokenizeInlines(
      [
        { text: 'the internationalization NASA camelCase 2024 ', flags: TokenFlag.None },
        { text: 'fnCall()', flags: TokenFlag.Code },
      ],
      0,
      -1,
      false,
      0,
      0,
    );
    tokens[4].parenDepth = 1; // 2024 inside parens
    scoreComplexity(tokens);

    expect(tokens[0].complexityFactor).toBe(0.9); // the
    expect(tokens[1].complexityFactor).toBe(1.22); // internationalization (20 chars -> +0.22)
    expect(tokens[2].complexityFactor).toBe(1.1); // NASA acronym
    expect(tokens[3].complexityFactor).toBe(1.1); // camelCase mid-word cap
    expect(tokens[4].complexityFactor).toBe(1.21); // 2024 (+0.15) + parenDepth (+0.06)
    expect(tokens[5].complexityFactor).toBe(1.28); // Code (+0.18) + mid-word cap (+0.10)
  });

  it('clamps complexityFactor within [0.88, 1.35]', () => {
    const { tokens } = tokenizeInlines(
      [{ text: 'SUPERLONG_12345_CODE_TOKEN_IDENTIFIER', flags: TokenFlag.Code }],
      0,
      -1,
      false,
      0,
      0,
    );
    tokens[0].parenDepth = 2;
    scoreComplexity(tokens);
    expect(tokens[0].complexityFactor).toBe(1.35);
  });
});

describe('buildPhraseChunks', () => {
  it('binds leading function words to head content words and anchors ORP on content word', () => {
    const { tokens } = tokenizeInlines(
      [{ text: 'sleep at home in the garden.', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );
    const chunks2 = buildPhraseChunks(tokens, 2);
    expect(chunks2.map((c) => c.text)).toEqual(['sleep', 'at home', 'in the', 'garden.']);

    // For [func + content] 2-word chunk 'at home', ORP anchors on 'home' (offset 3 + 1 = 4 -> 'o')
    const atHome = chunks2[1];
    expect(atHome.text.slice(atHome.orpOffset, atHome.orpOffset + atHome.orpLength)).toBe('o');

    const chunks3 = buildPhraseChunks(tokens, 3);
    expect(chunks3.map((c) => c.text)).toEqual(['sleep at home', 'in the garden.']);

    const { tokens: tokensSat } = tokenizeInlines(
      [{ text: 'she sat on the mat.', flags: TokenFlag.None }],
      0,
      -1,
      false,
      0,
      0,
    );
    expect(buildPhraseChunks(tokensSat, 3).map((c) => c.text)).toEqual(['she sat', 'on the mat.']);
  });

  it('never crosses block, media, sentence, clause, or citation boundaries', () => {
    const raw: RawIngestResult = {
      meta: { sourceType: 'markdown', title: 'Test' },
      blocks: [
        { type: 'paragraph', inlines: [{ text: 'First, second [1] third.', flags: TokenFlag.None }] },
        { type: 'figure', src: 'https://example.com/a.png', alt: 'Chart' },
        { type: 'paragraph', inlines: [{ text: 'Next block.', flags: TokenFlag.None }] },
      ],
      footnotes: {},
    };

    const doc = assembleDocument(raw);
    expect(doc.chunks2.map((c) => c.text)).toEqual([
      'First,',
      'second',
      '[1]',
      'third.',
      '\u{1F5BC}',
      'Next block.',
    ]);
    expect(doc.chunks2[0].startToken).toBe(0);
    expect(doc.chunks2[doc.chunks2.length - 1].endToken).toBe(doc.tokens.length);
  });
});

describe('assembleDocument', () => {
  it('builds headings, media tokens, paired dashes, paren stack, sentenceStarts, and deterministic id', () => {
    const raw: RawIngestResult = {
      meta: { sourceType: 'markdown', title: 'Spec Test', url: 'https://example.com/post?utm_source=x#top' },
      blocks: [
        { type: 'heading', level: 1, inlines: [{ text: 'Intro', flags: TokenFlag.None }] },
        {
          type: 'paragraph',
          inlines: [{ text: 'This — an aside (nested) — works in 2020–2024.', flags: TokenFlag.None }],
        },
        { type: 'code-block', language: 'ts', code: 'const x = 1;' },
        { type: 'table', headers: ['A'], rows: [['1']] },
        { type: 'math-block', tex: 'E=mc^2' },
        { type: 'hr' },
        { type: 'heading', level: 2, inlines: [{ text: 'End', flags: TokenFlag.None }] },
      ],
      footnotes: {},
    };

    const doc = assembleDocument(raw);
    const doc2 = assembleDocument(raw);
    expect(doc.id).toBe(doc2.id);

    expect(doc.headings).toHaveLength(2);
    expect(doc.headings[0]).toMatchObject({ headingIndex: 0, level: 1, title: 'Intro', startToken: 0 });
    expect(doc.headings[1]).toMatchObject({ headingIndex: 1, level: 2, title: 'End' });
    expect(doc.headings[0].endToken).toBe(doc.headings[1].startToken);
    expect(doc.headings[1].endToken).toBe(doc.tokens.length);

    // Inspectable media synthetic tokens
    const mediaTokens = doc.tokens.filter((t) => (t.flags & TokenFlag.InspectableMedia) !== 0);
    expect(mediaTokens.map((t) => t.display)).toEqual(['</>', '⊞', '∑']);

    // Paired dashes vs numeric en-dash range
    const pairedDashes = doc.tokens.filter((t) => (t.flags & TokenFlag.PairedDash) !== 0);
    expect(pairedDashes).toHaveLength(2);
    expect(pairedDashes.every((t) => t.display === '—')).toBe(true);

    const enDash = doc.tokens.find((t) => t.display === '–');
    expect(enDash).toBeDefined();
    expect((enDash?.flags ?? 0) & TokenFlag.PairedDash).toBe(0);

    // Paren context inside paired dashes and '(nested)'
    const nestedTok = doc.tokens.find((t) => t.display === '(nested)');
    expect(nestedTok?.parenContext).toEqual(['–']);
    expect(nestedTok?.parenDepth).toBe(2);

    expect(doc.sentenceStarts[0]).toBe(0);
    expect(doc.sentenceStarts.length).toBeGreaterThan(2);
  });
});
