import { describe, expect, it } from 'vitest';
import { getTokenDelayMs } from '../src/engine/timing';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { linearizeMathMl, sanitizeMathMl } from '../src/ingestion/mathml';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { TokenFlag } from '../src/shared/types';

const MATH_D =
  '<math class="ltx_Math" alttext="d(s_{i},s_{0})" display="inline"><semantics><mrow><mi>d</mi><mo>\u2061</mo><mrow><mo stretchy="false">(</mo><msub><mi>s</mi><mi>i</mi></msub><mo>,</mo><msub><mi>s</mi><mn>0</mn></msub><mo stretchy="false">)</mo></mrow></mrow><annotation encoding="application/x-tex">d(s_{i},s_{0})</annotation></semantics></math>';

function mathEl(html: string): Element {
  return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body.firstElementChild!;
}

describe('MathML helpers', () => {
  it('linearizes to a compact readable form with unicode sub/superscripts', () => {
    expect(linearizeMathMl(mathEl(MATH_D))).toBe('d(sᵢ,s₀)');
    expect(
      linearizeMathMl(mathEl('<math><mfrac><mi>a</mi><mrow><mi>b</mi><mo>-</mo><mn>1</mn></mrow></mfrac></math>')),
    ).toBe('a∕(b−1)');
    expect(linearizeMathMl(mathEl('<math><msup><mi>x</mi><mn>2</mn></msup></math>'))).toBe('x²');
  });

  it('sanitizes through an allowlist (no scripts, links, handlers or annotations)', () => {
    const dirty = mathEl(
      '<math display="inline" onclick="evil()"><mi href="javascript:alert(1)">x</mi><script>alert(1)</script><annotation encoding="application/x-tex">x</annotation></math>',
    );
    const clean = sanitizeMathMl(dirty);
    expect(clean).toBe('<math display="inline"><mi>x</mi>alert(1)</math>');
  });
});

describe('formula and emphasis ingestion', () => {
  const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(8);
  const html = `<html><head><title>P</title></head><body><article><h1>P</h1>${filler}
    <p>A very naive approach would be to penalize state distance, ${MATH_D}, between states.
    This is <span class="ltx_text ltx_font_bold">really important</span> and <span class="ltx_font_italic">subtle</span>.</p>
    ${filler}</article></body></html>`;
  const doc = assembleDocument(ingestHtml(html, { url: 'https://arxiv.org/html/x', title: 'P', sourceType: 'webpage' }));

  it('keeps an inline formula as one Math token with its MathML', () => {
    const tok = doc.tokens.find((t) => t.flags & TokenFlag.Math)!;
    expect(tok).toBeDefined();
    expect(tok.raw).toBe('d(sᵢ,s₀),');
    expect(doc.math?.['d(sᵢ,s₀)']).toContain('<msub>');
    expect(doc.math?.['d(sᵢ,s₀)']).not.toContain('annotation');
  });

  it('keeps bold and italic from styled spans', () => {
    const bold = doc.tokens.filter((t) => t.flags & TokenFlag.Bold).map((t) => t.raw);
    const italic = doc.tokens.filter((t) => t.flags & TokenFlag.Italic).map((t) => t.raw);
    expect(bold).toEqual(['really', 'important']);
    expect(italic).toEqual(['subtle.']);
  });

  it('paces formulas much slower than words', () => {
    const mathIdx = doc.tokens.findIndex((t) => t.flags & TokenFlag.Math);
    const wordIdx = doc.tokens.findIndex((t) => t.raw === 'between');
    const s = { ...DEFAULT_SETTINGS, adaptivePacing: false };
    const mathMs = getTokenDelayMs(doc, mathIdx, s, 300);
    const wordMs = getTokenDelayMs(doc, wordIdx, s, 300);
    expect(mathMs).toBeGreaterThan(wordMs * 3);
  });
});
