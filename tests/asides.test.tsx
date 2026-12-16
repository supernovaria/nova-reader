import { describe, expect, it } from 'vitest';
import { assembleDocument } from '../src/ingestion/assemble';
import { asideLevel, asideRuns, type AsideKind } from '../src/shared/asides';
import { HIGHLIGHT_NAMES } from '../src/shared/constants';
import { DEFAULT_SETTINGS, validateSettings } from '../src/shared/setting-descriptors';
import { TokenFlag, type NovaDocument, type RawIngestResult } from '../src/shared/types';

function docOf(...paragraphs: string[]): NovaDocument {
  const raw: RawIngestResult = {
    meta: { sourceType: 'markdown', title: 'Asides' },
    footnotes: {},
    blocks: paragraphs.map((text) => ({ type: 'paragraph' as const, inlines: [{ text, flags: TokenFlag.None }] })),
  };
  return assembleDocument(raw);
}

const ALL = new Set<AsideKind>(['parens', 'quotes', 'dashes']);

/** word → level, for each token of the document */
function levels(text: string, targets: ReadonlySet<AsideKind> = ALL): [string, number][] {
  const doc = docOf(text);
  return doc.tokens.map((t, i) => [t.display, asideLevel(doc.tokens, i, targets)]);
}

describe('aside classification', () => {
  it('parentheses: the delimiters dim with the words, nothing outside', () => {
    expect(levels('a word (with an aside) here')).toEqual([
      ['a', 0],
      ['word', 0],
      ['(with', 1],
      ['an', 1],
      ['aside)', 1],
      ['here', 0],
    ]);
  });

  it('a one-word parenthetical', () => {
    expect(levels('see (1) above')).toEqual([
      ['see', 0],
      ['(1)', 1],
      ['above', 0],
    ]);
  });

  it('quotes, including a one-word quote', () => {
    expect(levels('penalize “change to the environment.” This “so-called” thing')).toEqual([
      ['penalize', 0],
      ['“change', 1],
      ['to', 1],
      ['the', 1],
      ['environment.”', 1],
      ['This', 0],
      ['“so-called”', 1],
      ['thing', 0],
    ]);
  });

  it('dash asides', () => {
    const got = levels('many kinds of vase — many disruptive things — the agent');
    expect(got.filter(([, l]) => l > 0).map(([w]) => w)).toEqual(['—', 'many', 'disruptive', 'things', '—']);
  });

  it('nesting: a quote inside parentheses is one level deeper', () => {
    expect(levels('x (as in “a b” here) y')).toEqual([
      ['x', 0],
      ['(as', 1],
      ['in', 1],
      ['“a', 2],
      ['b”', 2],
      ['here)', 1],
      ['y', 0],
    ]);
  });

  it('only the targeted kinds count', () => {
    const parensOnly = new Set<AsideKind>(['parens']);
    expect(levels('x (as in “a b” here) y', parensOnly).map(([, l]) => l)).toEqual([0, 1, 1, 1, 1, 1, 0]);
    const quotesOnly = new Set<AsideKind>(['quotes']);
    expect(levels('x (as in “a b” here) y', quotesOnly).map(([, l]) => l)).toEqual([0, 0, 0, 1, 1, 0, 0]);
    expect(levels('a — b — c', new Set<AsideKind>(['parens'])).every(([, l]) => l === 0)).toBe(true);
  });

  it('brackets inside a formula or code are not asides', () => {
    const doc = docOf('distance d(s,t) between');
    const i = doc.tokens.findIndex((t) => t.display.startsWith('d('));
    doc.tokens[i].flags |= TokenFlag.Math;
    expect(asideLevel(doc.tokens, i, ALL)).toBe(0);
    doc.tokens[i].flags = (doc.tokens[i].flags & ~TokenFlag.Math) | TokenFlag.Code;
    expect(asideLevel(doc.tokens, i, ALL)).toBe(0);
  });

  it('older documents without cueContext still dim brackets, not quotes', () => {
    const doc = docOf('x (a “b c” d) y');
    for (const t of doc.tokens) delete t.cueContext;
    expect(doc.tokens.map((_, i) => asideLevel(doc.tokens, i, ALL))).toEqual([0, 1, 1, 1, 1, 0]);
  });

  it('runs group consecutive tokens at the same level and stop at block ends', () => {
    const doc = docOf('a (b c) d', '(e f) g');
    const runs = asideRuns(doc.tokens, 0, doc.tokens.length, ALL);
    expect(runs.map((r) => [doc.tokens[r.start].display, doc.tokens[r.end].display, r.level])).toEqual([
      ['(b', 'c)', 1],
      ['(e', 'f)', 1],
    ]);
    expect(asideRuns(doc.tokens, 0, doc.tokens.length, new Set())).toEqual([]);
  });
});

describe('dim asides settings', () => {
  it('defaults: off, 0.35, parentheses and dashes', () => {
    expect(DEFAULT_SETTINGS.dimAsides).toBe(false);
    expect(DEFAULT_SETTINGS.dimAsidesStrength).toBe(0.35);
    expect(DEFAULT_SETTINGS.dimAsidesTargets).toEqual(['parens', 'dashes']);
  });

  it('validates the targets list and clamps the strength', () => {
    const s = validateSettings({ dimAsidesTargets: ['dashes', 'bogus', 'quotes'], dimAsidesStrength: 2 });
    expect(s.dimAsidesTargets).toEqual(['quotes', 'dashes']);
    expect(s.dimAsidesStrength).toBe(0.7);
    expect(validateSettings({ dimAsidesTargets: 'parens' }).dimAsidesTargets).toEqual(['parens', 'dashes']);
    expect(validateSettings({ dimAsidesTargets: [] }).dimAsidesTargets).toEqual([]);
  });

  it('the highlight names are registered for the overlay cleanup', () => {
    expect(HIGHLIGHT_NAMES).toEqual(expect.arrayContaining(['nova-aside-1', 'nova-aside-2', 'nova-aside-3']));
  });
});

describe('dim asides rendering', () => {
  it('paints the aside highlights when on and clears them when off', async () => {
    const { render } = await import('preact');
    const { ReaderEngine } = await import('../src/engine/reader-engine');
    const { resetDbConnectionForTest } = await import('../src/storage/idb-store');
    const { disposeSettingsStore, updateSettings } = await import('../src/storage/settings-store');
    const { ProseStage } = await import('../src/ui/ProseStage');

    // jsdom has no CSS Highlight API: a minimal registry stands in
    const registry = new Map<string, { ranges: Range[] }>();
    class FakeHighlight {
      ranges: Range[];
      priority = 0;
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    const g = globalThis as unknown as { CSS?: { highlights?: unknown }; Highlight?: unknown };
    const prevCss = g.CSS;
    const prevHighlight = g.Highlight;
    g.CSS = { ...(prevCss ?? {}), highlights: registry };
    g.Highlight = FakeHighlight;
    if (!Range.prototype.getClientRects) Range.prototype.getClientRects = (() => []) as unknown as () => DOMRectList;
    if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);

    const flushUi = async () => {
      for (let k = 0; k < 2; k++) await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    };

    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, dimAsides: true, dimAsidesTargets: ['parens', 'quotes', 'dashes'] });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const engine = new ReaderEngine();
    await engine.loadDocument(docOf('One (two “three four” five) six — seven — eight.'), 0);
    engine.setMode('prose');
    try {
      render(<ProseStage engine={engine} rootNode={document} />, container);
      await flushUi();
      const text = (name: string) => registry.get(name)?.ranges.map((r) => r.toString()) ?? [];
      expect(text('nova-aside-1')).toEqual(['(two', 'five)', '— seven —']);
      expect(text('nova-aside-2')).toEqual(['“three four”']);

      updateSettings({ dimAsidesTargets: ['quotes'] });
      await flushUi();
      expect(text('nova-aside-1')).toEqual(['“three four”']);
      expect(registry.has('nova-aside-2')).toBe(false);

      updateSettings({ dimAsides: false });
      await flushUi();
      expect(registry.has('nova-aside-1')).toBe(false);
    } finally {
      render(null, container);
      container.remove();
      engine.dispose();
      disposeSettingsStore();
      await resetDbConnectionForTest();
      g.CSS = prevCss;
      g.Highlight = prevHighlight;
    }
  });
});
