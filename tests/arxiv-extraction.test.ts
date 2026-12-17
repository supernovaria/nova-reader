import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findReferenceBlocks, lookupCitation } from '../src/engine/references';
import { findBackSections } from '../src/engine/sections';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { compactAuthors, normalizeBibliography, removePageFurniture } from '../src/ingestion/latexml';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures', name), 'utf8');

function docFrom(html: string, url: string) {
  return assembleDocument(ingestHtml(html, { url, sourceType: 'webpage' }));
}

const text = (doc: ReturnType<typeof docFrom>) => doc.tokens.map((t) => t.display).join(' ');

describe('arXiv HTML extraction (2407.04622 fixture)', () => {
  const doc = docFrom(fixture('arxiv-2407.04622.html'), 'https://arxiv.org/html/2407.04622v2');

  it('drops the skip link, the watermark and the stray report number', () => {
    const head = doc.tokens.slice(0, 60).map((t) => t.display).join(' ');
    expect(text(doc)).not.toContain('Skip to main content');
    expect(text(doc)).not.toMatch(/arXiv:2407\.04622v2 \[cs\.LG\]/);
    expect(head).not.toMatch(/(?:^| )001(?: |$)/);
  });

  it('renders the authors as one line, affiliations once and without labels', () => {
    const all = text(doc);
    expect(all).not.toContain('Affiliation:');
    expect(all).not.toContain('Equal contributions');
    const line = doc.blocks.find((b) => 'inlines' in b && b.inlines.map((s) => s.text).join('').startsWith('Zachary Kenton'));
    expect(line).toBeDefined();
    const lineText = line && 'inlines' in line ? line.inlines.map((s) => s.text).join('') : '';
    expect(lineText).toMatch(/^Zachary Kenton, Noah Y\. Siegel, .+ \(Google DeepMind\)$/);
    expect(lineText.match(/Google DeepMind/g)).toHaveLength(1);
  });

  it('keeps the bibliography as a list under References, still back matter', () => {
    const refs = findReferenceBlocks(doc);
    expect(refs.length).toBe(20);
    expect(refs.every((b) => b.type === 'list-item')).toBe(true);
    const first = refs[0];
    const firstText = 'inlines' in first ? first.inlines.map((s) => s.text).join('') : '';
    expect(firstText).toMatch(/^Agarwal et al\. 2024\. R\. Agarwal, A\. Singh/);
    expect(firstText).toContain('Many-shot in-context learning.');
    expect(findBackSections(doc).map((s) => s.kind)).toContain('references');
    // The entries sit under the References heading, before the appendices
    const refsHeading = doc.headings.find((h) => h.title === 'References');
    const nextHeading = doc.headings.find((h) => refsHeading && h.headingIndex > refsHeading.headingIndex);
    expect(refsHeading).toBeDefined();
    for (const b of refs) {
      if (!('startToken' in b)) throw new Error('reference entry without tokens');
      expect(b.startToken).toBeGreaterThan(refsHeading!.startToken);
      if (nextHeading) expect(b.startToken).toBeLessThan(nextHeading.startToken);
    }
  });

  it('lets citation cards find author-year entries', () => {
    const hits = lookupCitation(doc, '(Agarwal et al., 2024)');
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toContain('Many-shot in-context learning');
  });
});

describe('LaTeXML clean-ups', () => {
  const parse = (html: string, latexml = true) =>
    new DOMParser().parseFromString(
      latexml ? `<body><div class="ltx_page_main">${html}</div></body>` : `<body>${html}</body>`,
      'text/html',
    ).body;

  it('leaves ordinary pages alone: watermark-ish classes, ltx-like errors, bibliography-ish lists', () => {
    const root = parse(
      `<div class="watermark-note"><p>keep</p></div><div id="watermark-tr">also keep</div>
       <div class="ltx_para"><span class="ltx_ERROR">\\x</span><p>001</p></div>
       <a href="#main">Skip to main content</a>`,
      false,
    );
    removePageFurniture(root);
    compactAuthors(root);
    normalizeBibliography(root);
    expect(root.querySelector('.watermark-note')?.textContent).toBe('keep');
    expect(root.querySelector('#watermark-tr')?.textContent).toBe('also keep');
    expect(root.querySelector('.ltx_ERROR')).not.toBeNull();
    expect(root.textContent).toContain('001');
  });

  it('removes only arXiv\'s own watermark element on a LaTeXML page', () => {
    const root = parse(`<div class="watermark-note"><p>keep</p></div><div id="watermark-tr">arXiv:1 [cs.LG]</div>`);
    removePageFurniture(root);
    expect(root.textContent!.replace(/\s+/g, ' ').trim()).toBe('keep');
  });

  it('numbered bibliographies become an ordered list, labels and links kept', () => {
    const root = parse(`
      <ul class="ltx_biblist">
        <li id="bib.bibx1" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[1]</span>
          <span class="ltx_bibblock">Martin Abadi et al.</span>
          <span class="ltx_bibblock">“Deep Learning with Differential Privacy”, 2016</span></li>
        <li id="bib.bibx2" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[2]</span>
          <span class="ltx_bibblock">Pieter Abbeel</span>
          <span class="ltx_bibblock">URL <a href="https://example.org/x" class="ltx_ref ltx_url">https://example.org/x</a></span></li>
      </ul>`);
    normalizeBibliography(root);
    const list = root.querySelector('ol');
    expect(list).not.toBeNull();
    expect(root.querySelector('.ltx_page_main')!.querySelector('[class]')).toBeNull();
    const items = Array.from(list!.querySelectorAll('li')).map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
    expect(items).toEqual([
      'Martin Abadi et al. “Deep Learning with Differential Privacy”, 2016',
      'Pieter Abbeel URL https://example.org/x',
    ]);
    expect(list!.querySelector('a')?.getAttribute('href')).toBe('https://example.org/x');
  });

  it('author-year labels lose their parentheses and keep the year letter', () => {
    const root = parse(`
      <ul class="ltx_biblist">
        <li class="ltx_bibitem"><span class="ltx_tag ltx_role_refnum ltx_tag_bibitem">Wu et al. (2021a)</span>
          <span class="ltx_bibblock">J. Wu, L. Ouyang.</span><span class="ltx_bibblock">Recursively summarizing books.</span></li>
      </ul>`);
    normalizeBibliography(root);
    expect(root.querySelector('ul > li > strong')?.textContent).toBe('Wu et al. 2021a.');
    expect(root.querySelector('li')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(
      'Wu et al. 2021a. J. Wu, L. Ouyang. Recursively summarizing books.',
    );
  });

  it('compacts author blocks: names, then affiliations once; notes and e-mails left out', () => {
    const root = parse(`
      <div class="ltx_authors">
        <span class="ltx_creator ltx_role_author"><span class="ltx_personname">Ada Lovelace</span>
          <span class="ltx_note ltx_role_thanks"><sup class="ltx_note_mark">†</sup><span class="ltx_note_content">Equal contribution.</span></span>
          <span class="ltx_author_notes"><span class="ltx_contact ltx_role_affiliation"><span class="ltx_contact_name">Affiliation: </span>Equal contributions</span>
          <span class="ltx_contact ltx_role_affiliation"><span class="ltx_contact_name">Affiliation: </span>Analytical Society</span>
          <span class="ltx_contact ltx_role_email">ada@example.org</span></span></span>
        <span class="ltx_author_before">  </span>
        <span class="ltx_creator ltx_role_author"><span class="ltx_personname">Charles Babbage<sup>*</sup><br>Trinity College</span>
          <span class="ltx_author_notes"><span class="ltx_contact ltx_role_affiliation"><span class="ltx_contact_name">Affiliation: </span>Analytical Society</span></span></span>
      </div>`);
    compactAuthors(root);
    expect(root.textContent!.replace(/\s+/g, ' ').trim()).toBe(
      'Ada Lovelace, Charles Babbage (Analytical Society; Trinity College)',
    );
  });

  it('removes skip links, watermarks and unknown-macro leftovers, but not real paragraphs', () => {
    const root = parse(`
      <a href="#main" class="ds-skip-link">Skip to main content</a>
      <div id="watermark-tr">arXiv:2407.04622v2 [cs.LG] 12 Jul 2024</div>
      <div class="ltx_para"><span class="ltx_ERROR undefined">\\reportnumber</span><p class="ltx_p">001</p></div>
      <div class="ltx_para"><p class="ltx_p">We use <span class="ltx_ERROR">\\foo</span> a real sentence here.</p></div>
      <p><a href="#S2">Section 2</a> stays.</p>`);
    removePageFurniture(root);
    expect(root.textContent!.replace(/\s+/g, ' ').trim()).toBe('We use a real sentence here. Section 2 stays.');
  });
});
