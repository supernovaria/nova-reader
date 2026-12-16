import { afterEach, describe, expect, it } from 'vitest';
import { assembleDocument } from '../src/ingestion/assemble';
import { captureLiveDom } from '../src/ingestion/dom-capture';
import { extractInlineNotes, ingestHtml } from '../src/ingestion/html-ingestor';
import type { FootnoteDef } from '../src/shared/types';

/** Excerpt of https://arxiv.org/html/1606.06565v2 (LaTeXML markup, footnotes 1, 2 and 4) */
const ARXIV_EXCERPT = `
<!doctype html>
<html>
  <head><title>Concrete Problems in AI Safety</title></head>
  <body>
    <article class="ltx_document">
      <section id="S3" class="ltx_section">
        <h2 class="ltx_title ltx_title_section">Avoiding Negative Side Effects</h2>
        <div id="S3.p2" class="ltx_para">
          <p id="S3.p2.1" class="ltx_p">More broadly, for an agent operating in a large, multifaceted environment, an objective function that focuses on only one aspect of the environment may implicitly express indifference over other aspects of the environment<span id="footnote1" class="ltx_note ltx_role_footnote"><sup class="ltx_note_mark">1</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">1</sup>
            <span class="ltx_tag ltx_tag_note">1</span>


          Intuitively, this seems related to the frame problem, an obstacle in efficient specification for knowledge representation raised by <cite class="ltx_cite ltx_citemacro_cite">[<a href="#bib.bibx95" title="" class="ltx_ref">95</a>]</cite>.</span></span></span>. An agent optimizing this objective function might thus engage in major disruptions of the broader environment if doing so provides even a tiny advantage for the task at hand.</p>
        </div>
        <div id="S3.I1.i4.p3" class="ltx_para ltx_noindent">
          <p id="S3.I1.i4.p3.1" class="ltx_p">Another idea might be a “reward autoencoder”,<span id="footnote2" class="ltx_note ltx_role_footnote"><sup class="ltx_note_mark">2</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">2</sup>
                  <span class="ltx_tag ltx_tag_note">2</span>


                Thanks to Greg Wayne for suggesting this idea.</span></span></span> which tries to encourage a kind of “goal transparency” where an external observer can easily infer what the agent is trying to do.</p>
        </div>
        <div id="S5.p9" class="ltx_para">
          <p id="S5.p9.1" class="ltx_p">So a successful approach to hierarchical RL might naturally facilitate scalable oversight.<span id="footnote4" class="ltx_note ltx_role_footnote"><sup class="ltx_note_mark">4</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">4</sup>
                  <span class="ltx_tag ltx_tag_note">4</span>


                When implementing hierarchical RL, we may find that subagents take actions that don’t serve top-level agent’s real goals.</span></span></span></p>
        </div>
      </section>
    </article>
  </body>
</html>
`;

const NOTE_1 =
  'Intuitively, this seems related to the frame problem, an obstacle in efficient specification for knowledge representation raised by [95].';
const NOTE_2 = 'Thanks to Greg Wayne for suggesting this idea.';

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('arXiv / LaTeXML inline footnotes', () => {
  it('pre-pass: registers each note and leaves a neutral superscript link in its place', () => {
    const parsed = new DOMParser().parseFromString(ARXIV_EXCERPT, 'text/html');
    const footnotes: Record<string, FootnoteDef> = {
      'nova-note-1': { id: 'nova-note-1', label: 'x', text: 'An id that is already taken.' },
    };
    extractInlineNotes(parsed.body, footnotes);

    // Ids skip the one in use
    expect(footnotes['nova-note-2']).toEqual({ id: 'nova-note-2', label: '1', text: NOTE_1 });
    expect(footnotes['nova-note-3']).toEqual({ id: 'nova-note-3', label: '2', text: NOTE_2 });
    expect(footnotes['nova-note-4']?.label).toBe('4');

    expect(parsed.querySelector('.ltx_note')).toBeNull();
    const markers = Array.from(parsed.querySelectorAll('sup > a[href^="#nova-note-"]'));
    expect(markers.map((a) => a.textContent)).toEqual(['1', '2', '4']);
    // Nothing for Defuddle to delete or rewrite: no class, no footnote-looking href
    for (const a of markers) {
      expect(a.hasAttribute('class')).toBe(false);
      expect(a.parentElement!.hasAttribute('class')).toBe(false);
      expect(a.getAttribute('href')).not.toMatch(/^#(?:fn|footnote|cite|reference|r|b)/);
    }

    const text = (parsed.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).not.toContain('frame problem');
    expect(text).not.toContain('Greg Wayne');
    // A mark in front of the sentence's full stop moves behind it
    expect(text).toContain('aspects of the environment.1 An agent optimizing');
    expect(text).toContain('autoencoder”,2 which tries');
    expect(text).toContain('scalable oversight.4');
  });

  it('ingest: notes become footnote marks on their word instead of running text', () => {
    const doc = assembleDocument(
      ingestHtml(ARXIV_EXCERPT, { url: 'https://arxiv.org/html/1606.06565v2', sourceType: 'webpage' }),
    );

    expect(Object.values(doc.footnotes).map((f) => [f.label, f.text]).slice(0, 2)).toEqual([
      ['1', NOTE_1],
      ['2', NOTE_2],
    ]);
    const words = doc.tokens.map((t) => t.display);
    expect(words).not.toContain('Intuitively,');
    expect(words).not.toContain('Greg');

    const marked = doc.tokens.filter((t) => t.footnoteId !== null);
    expect(marked.map((t) => [t.display, t.strippedDisplay])).toEqual([
      ['environment.1', 'environment.'],
      ['autoencoder”,2', 'autoencoder”,'],
      ['oversight.4', 'oversight.'],
    ]);
    expect(doc.footnotes[marked[0].footnoteId!].text).toBe(NOTE_1);
  });

  it('live page capture keeps the notes for the same pre-pass', () => {
    const parsed = new DOMParser().parseFromString(ARXIV_EXCERPT, 'text/html');
    document.body.innerHTML = parsed.body.innerHTML;
    document.defaultView?.getSelection()?.removeAllRanges();
    const captured = captureLiveDom(document, { onlySelection: false });
    expect(captured).not.toBeNull();
    const raw = ingestHtml(captured!.html, {
      url: 'https://arxiv.org/html/1606.06565v2',
      sourceType: 'webpage',
      preExtractedFootnotes: captured!.footnotes,
    });
    expect(Object.values(raw.footnotes).map((f) => f.text)).toContain(NOTE_2);
    const doc = assembleDocument(raw);
    expect(doc.tokens.filter((t) => t.footnoteId !== null)).toHaveLength(3);
  });
});
