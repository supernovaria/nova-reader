import { zipSync, strToU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { TokenFlag } from '../src/shared/types';
import { captureLiveDom } from '../src/ingestion/dom-capture';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { ingestEpub, resolveZipPath } from '../src/ingestion/epub-ingestor';

function createDom(html: string, baseUrl = 'https://example.com/articles/post'): Document {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.head.innerHTML = `<base href="${baseUrl}">${parsed.head.innerHTML}`;
  document.body.innerHTML = parsed.body.innerHTML;
  document.title = parsed.title;
  document.defaultView?.getSelection()?.removeAllRanges();
  return document;
}

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.title = '';
  document.defaultView?.getSelection()?.removeAllRanges();
});

describe('captureLiveDom', () => {
  it('captures full page, strips noise, promotes noscript/lazy images, and strips trackers', () => {
    const doc = createDom(`
      <!doctype html>
      <html>
        <head>
          <title>Lazy Images &amp; Cleanup</title>
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <script>window.__evil = true;</script>
          <iframe src="https://ads.example.com"></iframe>
          <svg width="20" height="20"><path d="M0 0"></path></svg>
          <svg role="img" aria-label="Diagram"><circle cx="5" cy="5" r="4"></circle></svg>
          <article>
            <p>Main article paragraph with real images.</p>
            <img id="lazy1" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="/images/hero.jpg" alt="Hero">
            <img id="lazy2" data-lazy-src="sub/photo.webp" alt="Photo">
            <img id="lazy3" data-original="/images/orig.png" alt="Orig">
            <img id="full" data-src="/images/thumb.jpg" data-full-src="/images/full.jpg" alt="Full">
            <img id="srcset-img" src="/sm.jpg" srcset="/sm.jpg 400w, /md.jpg 800w, /lg.jpg 1600w" alt="Srcset">
            <picture>
              <source srcset="/pic-1x.webp 1x, /pic-2x.webp 2x">
              <img id="pic-img" src="/pic-fallback.jpg" alt="Picture">
            </picture>
            <noscript><img id="noscript-img" src="/images/noscript-real.jpg" alt="Noscript"></noscript>
            <img id="tiny-w" src="/icons/arrow.png" width="24" height="24" alt="Tiny">
            <img id="tiny-h" src="/icons/bar.png" width="200" height="16" alt="Thin">
            <img id="tracker" src="https://metrics.example.com/pixel.gif" alt="">
            <img id="avatar" src="/users/avatar-small.png" alt="Avatar">
          </article>
        </body>
      </html>
    `);

    const result = captureLiveDom(doc);
    expect(result).not.toBeNull();
    expect(result!.isSelection).toBe(false);
    expect(result!.title).toBe('Lazy Images & Cleanup');
    expect(result!.url).toBe(doc.URL);

    const outDoc = new DOMParser().parseFromString(result!.html, 'text/html');
    expect(outDoc.querySelector('script')).toBeNull();
    expect(outDoc.querySelector('style')).toBeNull();
    expect(outDoc.querySelector('iframe')).toBeNull();
    expect(outDoc.querySelector('noscript')).toBeNull();
    expect(outDoc.querySelectorAll('svg')).toHaveLength(1);
    expect(outDoc.querySelector('svg')?.getAttribute('role')).toBe('img');

    expect(outDoc.getElementById('lazy1')?.getAttribute('src')).toBe(
      'https://example.com/images/hero.jpg',
    );
    expect(outDoc.getElementById('lazy2')?.getAttribute('src')).toBe(
      'https://example.com/articles/sub/photo.webp',
    );
    expect(outDoc.getElementById('lazy3')?.getAttribute('src')).toBe(
      'https://example.com/images/orig.png',
    );
    expect(outDoc.getElementById('full')?.getAttribute('src')).toBe(
      'https://example.com/images/full.jpg',
    );
    expect(outDoc.getElementById('srcset-img')?.getAttribute('src')).toBe(
      'https://example.com/lg.jpg',
    );
    expect(outDoc.getElementById('pic-img')?.getAttribute('src')).toBe(
      'https://example.com/pic-2x.webp',
    );
    expect(outDoc.getElementById('noscript-img')?.getAttribute('src')).toBe(
      'https://example.com/images/noscript-real.jpg',
    );

    expect(outDoc.getElementById('tiny-w')).toBeNull();
    expect(outDoc.getElementById('tiny-h')).toBeNull();
    expect(outDoc.getElementById('tracker')).toBeNull();
    expect(outDoc.getElementById('avatar')).toBeNull();
  });

  it('deduplicates KaTeX and MathJax dual DOM without duplicating equations', () => {
    const doc = createDom(`
      <html>
        <head><title>Math Page</title></head>
        <body>
          <article>
            <p>Einstein wrote
              <span class="katex">
                <span class="katex-mathml">
                  <math><semantics><mrow><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math>
                </span>
                <span class="katex-html" aria-hidden="true">E=mc2</span>
              </span>
              in 1905.
            </p>
            <span class="katex-display">
              <span class="katex">
                <span class="katex-mathml">
                  <math display="block"><semantics><mrow><mi>a</mi></mrow><annotation encoding="application/x-tex">\\int_0^1 x\\,dx = \\frac{1}{2}</annotation></semantics></math>
                </span>
                <span class="katex-html" aria-hidden="true">integral</span>
              </span>
            </span>
            <mjx-container display="true" data-latex="\\sum_{i=1}^n i = \\frac{n(n+1)}{2}">visual</mjx-container>
          </article>
        </body>
      </html>
    `);

    const result = captureLiveDom(doc);
    expect(result).not.toBeNull();

    const outDoc = new DOMParser().parseFromString(result!.html, 'text/html');
    const mathNodes = Array.from(outDoc.querySelectorAll('nova-math'));
    expect(mathNodes).toHaveLength(3);
    expect(mathNodes[0].getAttribute('data-display')).toBe('inline');
    expect(mathNodes[0].textContent).toBe('E = mc^2');
    expect(mathNodes[1].getAttribute('data-display')).toBe('block');
    expect(mathNodes[1].textContent).toBe('\\int_0^1 x\\,dx = \\frac{1}{2}');
    expect(mathNodes[2].getAttribute('data-display')).toBe('block');
    expect(mathNodes[2].textContent).toBe('\\sum_{i=1}^n i = \\frac{n(n+1)}{2}');

    // Ensure visual fallback "E=mc2" was removed and E = mc^2 appears only once
    expect(outDoc.body.textContent).not.toContain('E=mc2');
    expect(outDoc.body.textContent?.match(/E = mc\^2/g)).toHaveLength(1);
  });

  it('extracts footnotes, strips backlink characters, and tags anchors with data-nova-footnote', () => {
    const doc = createDom(`
      <html>
        <head><title>Footnotes</title></head>
        <body>
          <article>
            <p>Claim one<a href="#fn1" role="doc-noteref">[1]</a> and claim two<sup><a href="#note-2">2</a></sup>.</p>
          </article>
          <section class="footnotes">
            <ol>
              <li id="fn1">Primary source detail. <a href="#fnref1" class="footnote-backref">↩</a></li>
              <li id="note-2">Secondary clarification. ↑</li>
            </ol>
          </section>
        </body>
      </html>
    `);

    const result = captureLiveDom(doc);
    expect(result).not.toBeNull();
    expect(result!.footnotes.fn1).toEqual({
      id: 'fn1',
      label: '[1]',
      text: 'Primary source detail.',
    });
    expect(result!.footnotes['note-2']).toEqual({
      id: 'note-2',
      label: '2',
      text: 'Secondary clarification.',
    });

    const outDoc = new DOMParser().parseFromString(result!.html, 'text/html');
    expect(outDoc.querySelector('a[href="#fn1"]')?.getAttribute('data-nova-footnote')).toBe('fn1');
    expect(outDoc.querySelector('a[href="#note-2"]')?.getAttribute('data-nova-footnote')).toBe(
      'note-2',
    );
  });

  it('handles selection mode: returns null when empty/whitespace and extracts footnotes from doc when active', () => {
    const doc = createDom(
      `
      <html>
        <head><title>Selection Article</title></head>
        <body>
          <p id="whitespace">   </p>
          <p id="target">Selected <a href="/docs/ref">link</a> with note<a id="fn-link" href="#cite-1" role="doc-noteref">[1]</a> and <img src="../pic.png" alt="Pic">.</p>
          <div id="cite-1">Citation body text. ↩</div>
        </body>
      </html>
    `,
      'https://example.com/blog/entry',
    );

    // No selection -> null when onlySelection: true
    expect(captureLiveDom(doc, { onlySelection: true })).toBeNull();

    // Whitespace-only selection -> null when onlySelection: true
    const sel = doc.defaultView!.getSelection()!;
    const wsRange = doc.createRange();
    wsRange.selectNodeContents(doc.getElementById('whitespace')!);
    sel.removeAllRanges();
    sel.addRange(wsRange);
    expect(captureLiveDom(doc, { onlySelection: true })).toBeNull();

    // Real selection -> captures HTML, resolves relative URLs, extracts footnote from doc
    const range = doc.createRange();
    range.selectNode(doc.getElementById('target')!);
    sel.removeAllRanges();
    sel.addRange(range);

    const captured = captureLiveDom(doc, { onlySelection: true });
    expect(captured).not.toBeNull();
    expect(captured!.isSelection).toBe(true);
    expect(captured!.title).toBe('Selection Article');
    expect(captured!.footnotes['cite-1']).toEqual({
      id: 'cite-1',
      label: '[1]',
      text: 'Citation body text.',
    });

    const fragDoc = new DOMParser().parseFromString(captured!.html, 'text/html');
    expect(fragDoc.querySelector('a[href^="https://"]')?.getAttribute('href')).toBe(
      'https://example.com/docs/ref',
    );
    expect(fragDoc.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/pic.png',
    );
  });
});

describe('ingestHtml', () => {
  it('walks headings, inline flags, nested lists without duplication, tables, code blocks, figures, callouts, and math', () => {
    const filler = Array.from({ length: 48 }, (_, i) => `word${i}`).join(' ');
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Rich Document</title>
          <meta name="author" content="Ada Lovelace">
        </head>
        <body>
          <nav><a href="/home">Home</a> <a href="/about">About</a></nav>
          <article>
            <h2>Section One</h2>
            <p>
              Normal <strong>bold</strong> <em>italic</em> <code>inlineCode</code>
              <del>struck</del> H<sub>2</sub>O x<sup>2</sup>
              <a href="/guide">Guide</a>
              <a href="#fn1" role="doc-noteref">[1]</a>
              ${filler}
            </p>
            <blockquote><p>Quoted wisdom from the past.</p></blockquote>
            <div class="callout callout-warning" data-callout="warning">
              <p>Careful with mutable state.</p>
            </div>
            <ol>
              <li>Outer first
                <ul>
                  <li>Nested alpha</li>
                  <li>Nested beta</li>
                </ul>
              </li>
              <li>Outer second</li>
            </ol>
            <figure>
              <img src="/assets/chart.png" alt="Growth chart">
              <figcaption>Annual growth rate</figcaption>
            </figure>
            <pre><code class="language-typescript">const x: number = 42;</code></pre>
            <table>
              <thead>
                <tr><th>Name</th><th>Score</th></tr>
              </thead>
              <tbody>
                <tr><td>Alice</td><td>98</td></tr>
                <tr><td>Bob</td><td>91</td></tr>
              </tbody>
            </table>
            <span class="katex-display">
              <span class="katex">
                <span class="katex-mathml">
                  <math display="block"><semantics><mrow><mi>E</mi></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math>
                </span>
                <span class="katex-html" aria-hidden="true">E=mc2</span>
              </span>
            </span>
            <hr>
          </article>
          <aside class="footnotes"><ol><li id="fn1">Footnote reference text. ↩</li></ol></aside>
        </body>
      </html>
    `;

    const res = ingestHtml(html, {
      url: 'https://example.com/posts/rich',
      sourceType: 'webpage',
    });

    expect(res.meta.title).toBe('Rich Document');
    expect(res.meta.author).toBe('Ada Lovelace');
    expect(res.footnotes.fn1?.text).toBe('Footnote reference text.');

    const headings = res.blocks.filter((b) => b.type === 'heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toMatchObject({ type: 'heading', level: 2 });

    const paragraphs = res.blocks.filter((b) => b.type === 'paragraph');
    expect(paragraphs.length).toBeGreaterThanOrEqual(1);
    const pSpans = paragraphs[0].type === 'paragraph' ? paragraphs[0].inlines : [];
    expect(pSpans.some((s) => s.text.includes('bold') && (s.flags & TokenFlag.Bold) !== 0)).toBe(
      true,
    );
    expect(
      pSpans.some((s) => s.text.includes('italic') && (s.flags & TokenFlag.Italic) !== 0),
    ).toBe(true);
    expect(
      pSpans.some((s) => s.text.includes('inlineCode') && (s.flags & TokenFlag.Code) !== 0),
    ).toBe(true);
    expect(
      pSpans.some((s) => s.text.includes('struck') && (s.flags & TokenFlag.Strike) !== 0),
    ).toBe(true);
    expect(pSpans.some((s) => s.text === '2' && (s.flags & TokenFlag.Sub) !== 0)).toBe(true);
    expect(pSpans.some((s) => s.text === '2' && (s.flags & TokenFlag.Sup) !== 0)).toBe(true);
    expect(
      pSpans.some((s) => s.text === 'Guide' && s.linkUrl === 'https://example.com/guide'),
    ).toBe(true);
    expect(pSpans.some((s) => s.text === '[1]' && s.footnoteId === 'fn1')).toBe(true);

    const quotes = res.blocks.filter((b) => b.type === 'blockquote');
    expect(quotes).toHaveLength(1);

    const listItems = res.blocks.filter((b) => b.type === 'list-item');
    expect(listItems).toHaveLength(4);
    expect(listItems[0]).toMatchObject({ type: 'list-item', ordered: true, index: 1, depth: 0 });
    expect(listItems[0].type === 'list-item' && listItems[0].inlines.map((s) => s.text).join('')).toBe(
      'Outer first',
    );
    expect(listItems[1]).toMatchObject({ type: 'list-item', ordered: false, index: 1, depth: 1 });
    expect(listItems[2]).toMatchObject({ type: 'list-item', ordered: false, index: 2, depth: 1 });
    expect(listItems[3]).toMatchObject({ type: 'list-item', ordered: true, index: 2, depth: 0 });

    const figures = res.blocks.filter((b) => b.type === 'figure');
    expect(figures).toEqual([
      {
        type: 'figure',
        src: 'https://example.com/assets/chart.png',
        alt: 'Growth chart',
        captionText: 'Annual growth rate',
      },
    ]);

    const codeBlocks = res.blocks.filter((b) => b.type === 'code-block');
    expect(codeBlocks).toEqual([
      { type: 'code-block', language: 'typescript', code: 'const x: number = 42;' },
    ]);

    const tables = res.blocks.filter((b) => b.type === 'table');
    expect(tables).toEqual([
      {
        type: 'table',
        headers: ['Name', 'Score'],
        rows: [
          ['Alice', '98'],
          ['Bob', '91'],
        ],
      },
    ]);

    const mathBlocks = res.blocks.filter((b) => b.type === 'math-block');
    expect(mathBlocks).toEqual([{ type: 'math-block', tex: 'E = mc^2' }]);

    expect(res.blocks.some((b) => b.type === 'hr')).toBe(true);
  });

  it('uses short-article fallback without falling prey to a greedy teaser <article>', () => {
    const html = `
      <html>
        <head><title>Short Article Test</title></head>
        <body>
          <article class="teaser">Subscribe today!</article>
          <main>
            <h1>Real Micro Essay</h1>
            <p>This concise essay explains why short articles under forty words still deserve clean extraction.</p>
          </main>
        </body>
      </html>
    `;

    const res = ingestHtml(html, { url: 'https://example.com/micro' });
    const allText = res.blocks
      .map((b) => ('inlines' in b ? b.inlines.map((s) => s.text).join('') : ''))
      .join(' ');
    expect(allText).toContain('Real Micro Essay');
    expect(allText).toContain('short articles under forty words');
  });

  it('preserves callouts, ordered list start indices, and inline math in selection mode', () => {
    const html = `
      <aside data-callout="tip">Quick tip: press <strong>Space</strong> to pause.</aside>
      <ol start="5"><li>Fifth item</li><li>Sixth item</li></ol>
      <p>Inline math <span class="katex"><annotation encoding="application/x-tex">a^2 + b^2</annotation><span class="katex-html">a2+b2</span></span> here.</p>
    `;
    const res = ingestHtml(html, { sourceType: 'selection', title: 'Selected Passage' });
    expect(res.blocks[0]).toMatchObject({ type: 'callout', calloutKind: 'tip' });
    expect(res.blocks[1]).toMatchObject({ type: 'list-item', ordered: true, index: 5, depth: 0 });
    expect(res.blocks[2]).toMatchObject({ type: 'list-item', ordered: true, index: 6, depth: 0 });
    expect(res.blocks[3].type === 'paragraph' && res.blocks[3].inlines.map((s) => s.text).join('')).toBe(
      'Inline math a^2 + b^2 here.',
    );
  });

  it('runs KaTeX deduplication and footnote extraction on raw pasted HTML without preExtractedFootnotes', () => {
    const html = `
      <p>Raw paste with note<a href="#fn-raw" role="doc-noteref">[1]</a> and <math display="block"><annotation encoding="application/x-tex">\\alpha + \\beta</annotation></math></p>
      <div id="fn-raw">Pasted footnote text. ↑</div>
    `;
    const res = ingestHtml(html, { sourceType: 'paste' });
    expect(res.footnotes['fn-raw']?.text).toBe('Pasted footnote text.');
    expect(res.blocks.some((b) => b.type === 'math-block' && b.tex === '\\alpha + \\beta')).toBe(true);
  });
});

describe('resolveZipPath & ingestEpub', () => {
  it('normalizes POSIX paths, dot segments, fragments, and percent-encoded characters', () => {
    expect(resolveZipPath('OEBPS/Text', '../Images/pic%201.png#frag')).toBe(
      'OEBPS/Images/pic 1.png',
    );
    expect(resolveZipPath('OEBPS', './Text/ch1.xhtml')).toBe('OEBPS/Text/ch1.xhtml');
    expect(resolveZipPath('', '/META-INF/container.xml')).toBe('META-INF/container.xml');
  });

  it('parses an in-memory EPUB ZIP in spine order and embeds relative images as base64', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`;

    // Note: ch2 appears before ch1 in manifest, while spine puts ch1 first!
    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
      <package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <metadata>
          <dc:title>Test EPUB Book</dc:title>
          <dc:creator>Grace Hopper</dc:creator>
        </metadata>
        <manifest>
          <item id="c2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
          <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
          <item id="c3" href="Text/ch3.xhtml" media-type="application/xhtml+xml"/>
          <item id="c4" href="Text/ch4.xhtml" media-type="application/xhtml+xml"/>
          <item id="img1" href="Images/pic.png" media-type="image/png"/>
        </manifest>
        <spine>
          <itemref idref="c1"/>
          <itemref idref="c2"/>
          <itemref idref="c3"/>
          <itemref idref="c4"/>
        </spine>
      </package>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml">
        <body>
          <h1>Chapter One</h1>
          <p>First chapter paragraph with a footnote<a href="#fn1" role="doc-noteref">1</a>.</p>
          <img src="../Images/pic.png" alt="Cover diagram"/>
          <aside id="fn1">Chapter one note. ↩</aside>
        </body>
      </html>`;

    const ch2 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>Chapter Two</h2><p>Second chapter body.</p></body></html>`;
    const ch3 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>Chapter Three</h2><p>Third chapter body.</p></body></html>`;
    const ch4 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>Chapter Four</h2><p>Fourth chapter body.</p></body></html>`;

    const zipped = zipSync({
      'META-INF/container.xml': strToU8(containerXml),
      'OEBPS/content.opf': strToU8(contentOpf),
      'OEBPS/Text/ch1.xhtml': strToU8(ch1),
      'OEBPS/Text/ch2.xhtml': strToU8(ch2),
      'OEBPS/Text/ch3.xhtml': strToU8(ch3),
      'OEBPS/Text/ch4.xhtml': strToU8(ch4),
      'OEBPS/Images/pic.png': pngBytes,
    });

    const result = await ingestEpub(zipped.buffer as ArrayBuffer, 'test-book.epub');

    expect(result.meta).toEqual({
      sourceType: 'epub',
      title: 'Test EPUB Book',
      author: 'Grace Hopper',
    });

    const headings = result.blocks.filter((b) => b.type === 'heading');
    expect(
      headings.map((h) => (h.type === 'heading' ? h.inlines.map((s) => s.text).join('') : '')),
    ).toEqual(['Chapter One', 'Chapter Two', 'Chapter Three', 'Chapter Four']);

    const figures = result.blocks.filter((b) => b.type === 'figure');
    expect(figures).toHaveLength(1);
    expect(figures[0].type === 'figure' && figures[0].src).toMatch(/^data:image\/png;base64,/);
    expect(figures[0]).toMatchObject({ type: 'figure', alt: 'Cover diagram' });

    expect(result.footnotes.fn1?.text).toBe('Chapter one note.');
  });

  it('skips embedding individual EPUB images larger than 2 MB', async () => {
    const hugeBytes = new Uint8Array(2 * 1024 * 1024 + 16);
    const containerXml = `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
    const contentOpf = `<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <metadata><dc:title>Large Image Book</dc:title></metadata>
      <manifest>
        <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        <item id="big" href="huge.png" media-type="image/png"/>
      </manifest>
      <spine><itemref idref="c1"/></spine>
    </package>`;
    const ch1 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Text</p><img src="huge.png" alt="Huge"/></body></html>`;

    const zipped = zipSync({
      'META-INF/container.xml': strToU8(containerXml),
      'content.opf': strToU8(contentOpf),
      'ch1.xhtml': strToU8(ch1),
      'huge.png': hugeBytes,
    });

    const result = await ingestEpub(zipped.buffer as ArrayBuffer, 'huge.epub');
    const fig = result.blocks.find((b) => b.type === 'figure');
    expect(fig).toBeDefined();
    expect(fig?.type === 'figure' && fig.src.startsWith('data:')).toBe(false);
  });
});

describe('arXiv / LaTeXML cross-references', () => {
  it('keeps ltx_ref figure links and citations that Defuddle would delete', () => {
    const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(8);
    const html = `<html><body><article><h1>Paper</h1>${filler}
      <p class="ltx_p">We plot curves in <a href="#S4.F6" class="ltx_ref"><span class="ltx_text ltx_ref_tag">Figure</span>&nbsp;<span class="ltx_text ltx_ref_tag">6</span></a>, as shown before
      (<a href="#bib.bib12" class="ltx_ref">Burns et al., 2023</a>; <a href="#bib.bib7" class="ltx_ref">Wei, 2022</a>).</p>
      <figure id="S4.F6"><figcaption>Figure 6: caption</figcaption></figure></article></body></html>`;
    const raw = ingestHtml(html, { url: 'https://arxiv.org/html/2312.09390v1', sourceType: 'webpage' });
    const para = raw.blocks.find(
      (b) => b.type === 'paragraph' && b.inlines.some((s) => s.text.includes('We plot')),
    );
    expect(para).toBeDefined();
    const inlines = (para as Extract<typeof para, { inlines: unknown }>)!.inlines;
    const text = inlines.map((s) => s.text).join('');
    expect(text).toContain('in Figure 6, as shown');
    expect(text).toContain('(Burns et al., 2023; Wei, 2022).');
    const fig = inlines.find((s) => s.text === 'Figure 6');
    expect(fig?.linkUrl).toBe('https://arxiv.org/html/2312.09390v1#S4.F6');
  });
});

describe('in-page link targets', () => {
  const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(8);
  const html = `<html><body><article><h1>Paper</h1>
    <section id="S1"><h2>1 Introduction</h2>${filler}
      <p>See <a href="#S2.F1" class="ltx_ref">Figure 1</a> and <a href="#S2" class="ltx_ref">Section 2</a> and <a href="#A1" class="ltx_ref">Appendix A</a>.</p>
    </section>
    <section id="S2"><h2>2 Results</h2>${filler}
      <figure id="S2.F1"><figure><img src="a.png"><figcaption>(a)</figcaption></figure>
        <img src="main.png"><figcaption>Figure 1: Accuracy across model sizes.</figcaption></figure>
    </section>
    <section id="A1" class="ltx_appendix"><h2 class="ltx_title_appendix">Appendix A Training details</h2>${filler}</section>
  </article></body></html>`;

  it('maps link targets to blocks by heading / caption text and keeps the appendix', () => {
    const raw = ingestHtml(html, { url: 'https://arxiv.org/html/x', sourceType: 'webpage' });
    const text = (i: number | undefined) => {
      if (i === undefined) return 'MISSING';
      const b = raw.blocks[i];
      return b.type === 'figure' ? `figure:${b.captionText}` : 'inlines' in b ? `${b.type}:${b.inlines.map((s) => s.text).join('')}` : b.type;
    };
    expect(text(raw.anchors?.['S2'])).toBe('heading:2 Results');
    expect(text(raw.anchors?.['S2.F1'])).toBe('figure:Figure 1: Accuracy across model sizes.');
    expect(text(raw.anchors?.['A1'])).toBe('heading:Appendix A Training details');
  });
});
