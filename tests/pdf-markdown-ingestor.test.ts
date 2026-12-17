import { describe, expect, it } from 'vitest';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { ingestPdf } from '../src/ingestion/pdf-ingestor';
import { TokenFlag } from '../src/shared/types';

/**
 * Builds a minimal valid multi-page PDF byte buffer in pure JS so ingestPdf()
 * can be exercised directly against pdfjs-dist without mocking.
 */
function buildTestPdfBuffer(pages: string[]): ArrayBuffer {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // 1
  const pagesId = addObj(''); // 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3

  const pageIds: number[] = [];
  for (const streamContent of pages) {
    const contentId = addObj(`<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) {
    bytes[i] = pdf.charCodeAt(i) & 0xff;
  }
  return bytes.buffer;
}

describe('ingestMarkdown', () => {
  it('parses headings, formatting, lists, blockquotes, code, tables, hr, figures, and footnotes', () => {
    const md = [
      '# Main Title',
      '',
      'A paragraph with **bold**, *italic*, `code`, ~~strike~~, [link](https://example.com), and footnote[^1].',
      '',
      '> Quoted line.',
      '',
      '- Item one',
      '  - Nested item',
      '1. Ordered first',
      '',
      '![Diagram](https://example.com/img.png "Fig caption")',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '| Col A | Col B |',
      '| ----- | ----- |',
      '| 1     | 2     |',
      '',
      '---',
      '',
      'INTRODUCTION',
      '',
      'Plain body text.',
      '',
      '[^1]: Footnote explanation text.',
    ].join('\n');

    const res = ingestMarkdown(md);
    expect(res.meta.sourceType).toBe('markdown');
    expect(res.meta.title).toBe('Main Title');

    expect(res.footnotes['fn-1']).toEqual({
      id: 'fn-1',
      label: '1',
      text: 'Footnote explanation text.',
    });

    const types = res.blocks.map((b) => b.type);
    expect(types).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'list-item',
      'list-item',
      'list-item',
      'figure',
      'code-block',
      'table',
      'hr',
      'heading',
      'paragraph',
    ]);

    const para = res.blocks[1];
    if (para.type !== 'paragraph') throw new Error('expected paragraph');
    expect(para.inlines.some((s) => (s.flags & TokenFlag.Bold) !== 0 && s.text === 'bold')).toBe(true);
    expect(para.inlines.some((s) => (s.flags & TokenFlag.Italic) !== 0 && s.text === 'italic')).toBe(true);
    expect(para.inlines.some((s) => (s.flags & TokenFlag.Code) !== 0 && s.text === 'code')).toBe(true);
    expect(para.inlines.some((s) => (s.flags & TokenFlag.Strike) !== 0 && s.text === 'strike')).toBe(true);
    expect(para.inlines.some((s) => s.linkUrl === 'https://example.com' && s.text === 'link')).toBe(true);
    expect(
      para.inlines.some((s) => s.footnoteId === 'fn-1' && (s.flags & TokenFlag.Sup) !== 0 && s.text === '[1]'),
    ).toBe(true);

    const nestedItem = res.blocks[4];
    expect(nestedItem).toMatchObject({ type: 'list-item', ordered: false, depth: 1 });

    const orderedItem = res.blocks[5];
    expect(orderedItem).toMatchObject({ type: 'list-item', ordered: true, index: 1, depth: 0 });

    expect(res.blocks[6]).toMatchObject({
      type: 'figure',
      src: 'https://example.com/img.png',
      alt: 'Diagram',
      captionText: 'Fig caption',
    });

    expect(res.blocks[7]).toMatchObject({ type: 'code-block', language: 'ts', code: 'const a = 1;' });
    expect(res.blocks[8]).toMatchObject({ type: 'table', headers: ['Col A', 'Col B'], rows: [['1', '2']] });
    expect(res.blocks[10]).toMatchObject({ type: 'heading', level: 2 });
  });
});

describe('ingestMarkdown inline images', () => {
  it('an image inside running text becomes its own figure between the text around it; linked badges stay text', () => {
    const raw = ingestMarkdown(
      'Some text before ![A chart](https://example.com/chart.png "Figure 1. Growth") and after it.\n\n[![badge](https://img.shields.io/x.svg)](https://example.com) Badge line.',
      { title: 'T' },
    );
    expect(raw.blocks.map((b) => b.type)).toEqual(['paragraph', 'figure', 'paragraph', 'paragraph']);
    const fig = raw.blocks[1] as { type: 'figure'; src: string; alt: string; captionText?: string };
    expect(fig.src).toBe('https://example.com/chart.png');
    expect(fig.alt).toBe('A chart');
    expect(fig.captionText).toBe('Figure 1. Growth');
    const text = (i: number) => (raw.blocks[i] as { inlines: { text: string }[] }).inlines.map((s) => s.text).join('').trim();
    expect(text(0)).toBe('Some text before');
    expect(text(2)).toBe('and after it.');
    expect(text(3)).toContain('badge');
  });
});

describe('ingestPdf', () => {
  it('extracts headings, strips running headers/footers and page numbers, de-hyphenates, and splits paragraphs', async () => {
    const makePage = (pageNum: number, bodyCommands: string) =>
      [
        'BT /F1 10 Tf 72 750 Td (Journal of Speed Reading) Tj ET',
        `BT /F1 10 Tf 280 40 Td (Page ${pageNum} of 3) Tj ET`,
        bodyCommands,
      ].join('\n');

    const p1 = makePage(
      1,
      [
        'BT /F1 20 Tf 72 680 Td (Document Title) Tj ET',
        'BT /F1 12 Tf 72 640 Td (This is an algo-) Tj ET',
        'BT /F1 12 Tf 72 624 Td (rithm and a self-) Tj ET',
        'BT /F1 12 Tf 72 608 Td (contained module.) Tj ET',
        'BT /F1 12 Tf 72 570 Td (Second paragraph starts here.) Tj ET',
      ].join('\n'),
    );

    const p2 = makePage(
      2,
      [
        'BT /F1 16 Tf 72 680 Td (Methods Section) Tj ET',
        'BT /F1 12 Tf 72 640 Td (Third paragraph on page two.) Tj ET',
      ].join('\n'),
    );

    const p3 = makePage(
      3,
      [
        'BT /F1 12 Tf 72 640 Td (Final paragraph on page three.) Tj ET',
      ].join('\n'),
    );

    const buf = buildTestPdfBuffer([p1, p2, p3]);
    const res = await ingestPdf(buf, 'sample-paper.pdf');

    expect(res.meta.sourceType).toBe('pdf');
    expect(res.meta.title).toBe('Document Title');

    const allText = res.blocks
      .map((b) => ('inlines' in b ? b.inlines.map((s) => s.text).join('') : ''))
      .join('\n');

    // Running header and page numbers must be stripped
    expect(allText).not.toContain('Journal of Speed Reading');
    expect(allText).not.toContain('Page 1 of 3');
    expect(allText).not.toContain('Page 2 of 3');

    // Headings inferred by font height
    expect(res.blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(res.blocks[0] && 'inlines' in res.blocks[0] ? res.blocks[0].inlines[0].text : '').toBe('Document Title');

    // De-hyphenation: 'algo-' + 'rithm' -> 'algorithm', 'self-' + 'contained' -> 'self-contained'
    expect(res.blocks[1]).toMatchObject({ type: 'paragraph' });
    const p1Text = 'inlines' in res.blocks[1] ? res.blocks[1].inlines[0].text : '';
    expect(p1Text).toBe('This is an algorithm and a self-contained module.');

    // Paragraph break from vertical gap
    expect(res.blocks[2]).toMatchObject({ type: 'paragraph' });
    const p2Text = 'inlines' in res.blocks[2] ? res.blocks[2].inlines[0].text : '';
    expect(p2Text).toBe('Second paragraph starts here.');

    // Level 2 heading on page 2 (16pt / 12pt = 1.333x >= 1.32x)
    expect(res.blocks[3]).toMatchObject({ type: 'heading', level: 2 });
  });
});
