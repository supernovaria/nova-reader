import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestFileToDocument, ingestPasteToDocument } from '../src/ingestion/client-ingest';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { NovaDocument } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { tokensToText } from '../src/ui/ContextMenu';
import { ReaderApp } from '../src/ui/ReaderApp';
import { closeSearch, searchState } from '../src/ui/search/search-state';
import { RsvpStage } from '../src/ui/RsvpStage';
import { settingsSheetOpen } from '../src/ui/overlay-state';
import { SettingsSheet } from '../src/ui/settings/SettingsSheet';

function buildArticleDocument(): NovaDocument {
  const html = `
    <!doctype html>
    <html>
      <head><title>Integration Architecture Notes</title></head>
      <body>
        <article>
          <h1>Introduction to Focus</h1>
          <p>Careful reading builds durable mental models across complex systems. Every sentence carries structured signal.</p>
          <h2>Adaptive Timing Mechanics</h2>
          <p>Dynamic prefix timers compute exact millisecond durations for every section. Punctuation pauses preserve natural cadence.</p>
          <h2>Spatial Navigation</h2>
          <p>Minimap outline ticks let readers jump directly to key sections like quantum telemetry without losing flow.</p>
        </article>
      </body>
    </html>
  `;
  const raw = ingestHtml(html, {
    url: 'https://example.com/architecture-notes',
    title: 'Integration Architecture Notes',
    sourceType: 'webpage',
  });
  return assembleDocument(raw);
}

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

describe('ReaderApp full integration', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;
  let doc: NovaDocument;

  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
    if (typeof Range !== 'undefined') {
      if (!Range.prototype.getClientRects) {
        Range.prototype.getClientRects = (() => [] as unknown as DOMRectList);
      }
      if (!Range.prototype.getBoundingClientRect) {
        Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
      }
    }
    if (typeof window !== 'undefined' && !window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }),
      });
    }
  });

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      defaultMode: 'rsvp',
      showProseOnPause: true,
      rsvpFontSize: 48,
      proseFontSize: 19,
      wpm: 300,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    doc = buildArticleDocument();
    await engine.loadDocument(doc, 0);
  });

  afterEach(async () => {
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
    vi.restoreAllMocks();
  });

  it('collapses hidden citations into a single superscript marker with no bracket residue', async () => {
    const html = `<!doctype html><html><head><title>Cites</title></head><body><article>
      <p>Scaling laws hold across many regimes (Kaplan et al., 2020; Hoffmann et al., 2022; Wei, 2022). They were confirmed later [12].</p>
    </article></body></html>`;
    const citeDoc = assembleDocument(
      ingestHtml(html, { url: 'https://example.com/c', title: 'Cites', sourceType: 'webpage' }),
    );
    await engine.loadDocument(citeDoc, 0);
    updateSettings({ skipCitations: true, citationMarker: 'src' });
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const p = container.querySelector('.nova-prose-p');
    expect(p).not.toBeNull();
    const text = p!.textContent ?? '';
    expect(text).not.toMatch(/Kaplan|\(\s*;|;\s*\)/);
    const markers = Array.from(p!.querySelectorAll('.nova-cite-marker'));
    expect(markers.map((m) => m.textContent)).toEqual(['[srcs]', '[src]']);
    expect(markers[0].getAttribute('data-cite-count')).toBe('3');
    expect(text).toContain('regimes[srcs].');
    expect(text).toContain('later[src].');

    // "Show on original page" searches with the citations restored, as on the page
    const firstSentenceEnd = citeDoc.sentenceStarts[1] - 1;
    expect(tokensToText(citeDoc, 0, firstSentenceEnd)).toBe(
      'Scaling laws hold across many regimes (Kaplan et al., 2020; Hoffmann et al., 2022; Wei, 2022).',
    );
  });

  it('right-click opens the prose menu; Show on original page sends the sentence to the background', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const p = container.querySelector('.nova-prose-p')!;
    const textNode = Array.from(p.childNodes).find((n) => n.nodeType === Node.TEXT_NODE)!;
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
      const r = document.createRange();
      r.setStart(textNode, 2);
      return r;
    };
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    await flushUi();

    const items = Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-context-item'));
    expect(items.map((b) => b.textContent)).toEqual([
      'Show on original page',
      'Focus this line',
      'Highlight sentence',
      'Copy sentence',
      'Mark section as unread',
      'Continue on phone…',
    ]);
    // Marking the section from the menu: the menu says so next time
    items[4].click();
    await flushUi();
    expect(engine.unreadSections.value.size).toBe(1);
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    await flushUi();
    const again = Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-context-item'));
    expect(again[4].textContent).toBe('Mark as read');
    again[4].click();
    await flushUi();
    expect(engine.unreadSections.value.size).toBe(0);
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    await flushUi();
    items.splice(0, items.length, ...Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-context-item')));
    items[0].click();
    await flushUi();
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'NOVA_SHOW_ON_PAGE',
      url: 'https://example.com/architecture-notes',
      text: 'Careful reading builds durable mental models across complex systems.',
    });
    expect(container.querySelector('.nova-context-menu')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('in-page links scroll inside the reader without moving your line, and can go back', async () => {
    const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(8);
    const html = `<html><head><title>P</title></head><body><article><h1>P</h1>${filler}
      <p>We show results in <a href="#S2.F1" class="ltx_ref">Figure 1</a> clearly.</p>${filler}
      <figure id="S2.F1"><img src="https://example.com/main.png"><figcaption>Figure 1: Accuracy across sizes.</figcaption></figure>
      ${filler}</article></body></html>`;
    const linkDoc = assembleDocument(ingestHtml(html, { url: 'https://example.com/p', title: 'P', sourceType: 'webpage' }));
    await engine.loadDocument(linkDoc, 0);
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.nova-prose-link')).find(
      (a) => a.textContent?.includes('Figure'),
    )!;
    expect(link).toBeDefined();
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    await flushUi();
    expect(ev.defaultPrevented).toBe(true);
    // The jump only moves the view: your line / position stays where it was
    expect(engine.currentIndex.value).toBe(0);
    // ...and "Go back" becomes available in the bottom bar
    const back = Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-line-nav-btn')).find((b) =>
      b.textContent?.includes('Go back'),
    )!;
    expect(back.classList.contains('is-shown')).toBe(true);
    back.click();
    await flushUi();
    expect(back.classList.contains('is-shown')).toBe(false);

    // Backspace does the same; with nothing to go back to, the key is left alone
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flushUi();
    expect(back.classList.contains('is-shown')).toBe(true);
    const backspace = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    document.body.dispatchEvent(backspace);
    await flushUi();
    expect(backspace.defaultPrevented).toBe(true);
    expect(back.classList.contains('is-shown')).toBe(false);
    const again = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    document.body.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(false);
  });

  it('renders inline formulas as MathML in the text', async () => {
    const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(8);
    const html = `<html><head><title>P</title></head><body><article><h1>P</h1>${filler}
      <p>Penalize the distance <math alttext="s_{i}" display="inline"><semantics><msub><mi>s</mi><mi>i</mi></msub><annotation encoding="application/x-tex">s_{i}</annotation></semantics></math> here.</p>
      ${filler}</article></body></html>`;
    const mathDoc = assembleDocument(ingestHtml(html, { url: 'https://example.com/m', title: 'P', sourceType: 'webpage' }));
    await engine.loadDocument(mathDoc, 0);
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const span = container.querySelector('.nova-math-inline');
    expect(span).not.toBeNull();
    expect(span!.querySelector('msub')).not.toBeNull();
    expect(span!.closest('p')!.textContent).not.toContain('s_{i}');
  });

  it('1-4 switch between RSVP, Guided, Split and Reader', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const press = async (key: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await flushUi();
    };
    await press('2');
    expect(engine.mode.value).toBe('guided');
    await press('3');
    expect(engine.mode.value).toBe('split');
    await press('4');
    expect(engine.mode.value).toBe('prose');
    await press('1');
    expect(engine.mode.value).toBe('rsvp');
  });

  it("'.' pauses RSVP in place with faint context; Space still switches to the full text", async () => {
    engine.setMode('rsvp');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    engine.seekToToken(5);
    engine.play();
    await flushUi();
    expect(container.querySelector('.nova-rsvp-stage')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    await flushUi();
    expect(engine.playing.value).toBe(false);
    const stage = container.querySelector('.nova-rsvp-stage');
    expect(stage).not.toBeNull();
    expect(stage!.classList.contains('is-paused')).toBe(true);
    expect(container.querySelector('.nova-prose-stage')).toBeNull();
    const ctx = Array.from(container.querySelectorAll('.nova-rsvp-context')).map((el) => el.textContent);
    expect(ctx.join(' ').trim().length).toBeGreaterThan(0);

    // '.' again resumes
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    await flushUi();
    expect(engine.playing.value).toBe(true);

    // Space pauses the usual way: full text view
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await flushUi();
    expect(engine.playing.value).toBe(false);
    expect(container.querySelector('.nova-prose-stage')).not.toBeNull();
  });

  it('RSVP: the second word of a block does not reuse the first word\'s node as faint context', async () => {
    const para = doc.blocks.find((b) => b.type === 'paragraph');
    if (!para || !('startToken' in para)) throw new Error('fixture has no paragraph');
    engine.seekToToken(para.startToken);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await flushUi();
    const firstWordNode = container.querySelector('.nova-word-before');
    expect(firstWordNode).not.toBeNull();
    expect(container.querySelector('.nova-rsvp-context--before')).toBeNull();

    engine.seekToToken(para.startToken + 1);
    await flushUi();
    const context = container.querySelector('.nova-rsvp-context--before');
    expect(context).not.toBeNull();
    expect(context!.textContent).toBe(doc.tokens[para.startToken].display);
    // A reused node would fade out from full opacity, flashing the previous word
    expect(context).not.toBe(firstWordNode);
    expect(container.querySelector('.nova-word-before')).toBe(firstWordNode);
  });

  it('RSVP: words inside parentheses are dimmed, but the pivot letter keeps full colour', async () => {
    const para = doc.blocks.find((b) => b.type === 'paragraph');
    if (!para || !('startToken' in para)) throw new Error('fixture has no paragraph');
    const token = doc.tokens[para.startToken + 1];
    token.parenDepth = 1;
    engine.seekToToken(token.index);
    render(<RsvpStage engine={engine} rootNode={document} />, container);
    await flushUi();
    expect(container.querySelector<HTMLElement>('.nova-word-before')!.style.opacity).toBe('0.72');
    expect(container.querySelector<HTMLElement>('.nova-word-after > span')!.style.opacity).toBe('0.72');
    expect(container.querySelector<HTMLElement>('.nova-word-orp')!.style.opacity).toBe('');
  });

  it('bionic strength sets how much of each word is bold; its slider shows only with bionic on', async () => {
    engine.setMode('prose');
    updateSettings({ bionicMode: true, bionicStrength: 20 });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const boldOf = (word: string): string | undefined =>
      Array.from(container.querySelectorAll('.nova-prose-p .nova-bionic'))
        .find((b) => ((b.textContent ?? '') + (b.nextSibling?.textContent ?? '')).trim() === word)
        ?.textContent ?? undefined;
    expect(boldOf('durable')).toBe('du'); // ceil(7 * 0.2)
    updateSettings({ bionicStrength: 70 });
    await flushUi();
    expect(boldOf('durable')).toBe('durab'); // ceil(7 * 0.7)

    // The slider lives in All settings now; it is disabled (not hidden) while bionic is off
    settingsSheetOpen.value = true;
    render(<SettingsSheet engine={engine} />, container);
    await flushUi();
    const slider = () => container.querySelector<HTMLInputElement>('[data-setting="bionicStrength"] input[type="range"]');
    expect(slider()).not.toBeNull();
    expect([slider()!.min, slider()!.max, slider()!.value, slider()!.disabled]).toEqual(['20', '70', '70', false]);
    updateSettings({ bionicMode: false });
    await flushUi();
    expect(slider()!.disabled).toBe(true);
    settingsSheetOpen.value = false;
  });

  it('Play in Reader resumes the paced mode used last, from the reading position', async () => {
    // Guided was in use
    engine.setMode('guided');
    engine.setMode('prose');
    engine.play();
    expect(engine.mode.value).toBe('guided');
    engine.pause();

    // RSVP was the mode in use (here: the session default, never passed to setMode)
    updateSettings({ lastPacedMode: 'guided' });
    engine.setMode('rsvp');
    engine.setMode('prose');
    expect(engine.settings.value.lastPacedMode).toBe('rsvp');
    engine.seekToToken(4);
    engine.setReadingPosition(12);
    engine.play();
    expect(engine.mode.value).toBe('rsvp');
    expect(engine.currentIndex.value).toBe(12);
    expect(engine.readingPosition.value).toBeNull();
    engine.pause();

    // Moving the line last wins over an older scroll position
    engine.setMode('split');
    engine.setMode('prose');
    engine.setReadingPosition(20);
    engine.seekToToken(6);
    engine.play();
    expect(engine.mode.value).toBe('split');
    expect(engine.currentIndex.value).toBe(6);
    engine.pause();
  });

  it('transitions cleanly across rsvp (paused prose & active rsvp), guided, split, and prose modes', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    // Paused in rsvp mode with showProseOnPause=true -> renders ProseStage
    expect(engine.mode.value).toBe('rsvp');
    expect(engine.playing.value).toBe(false);
    expect(container.querySelector('.nova-prose-stage')).not.toBeNull();
    expect(container.querySelector('.nova-rsvp-stage')).toBeNull();

    // Start playing in rsvp mode -> switches to RsvpStage
    engine.play();
    await flushUi();
    expect(container.querySelector('.nova-rsvp-stage')).not.toBeNull();
    expect(container.querySelector('.nova-word-grid')).not.toBeNull();

    // Switch to Guided mode -> ProseStage stays mounted while playing
    engine.setMode('guided');
    await flushUi();
    expect(engine.mode.value).toBe('guided');
    expect(container.querySelector('.nova-prose-stage')).not.toBeNull();

    // Switch to Split mode -> SplitStage mounts both RsvpStage & ProseStage
    engine.setMode('split');
    await flushUi();
    expect(container.querySelector('.nova-split-stage')).not.toBeNull();
    expect(container.querySelector('.nova-rsvp-stage')).not.toBeNull();
    expect(container.querySelector('.nova-prose-stage')).not.toBeNull();

    // Switch to Prose mode via 'm' keyboard shortcut (split -> prose)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    await flushUi();
    expect(engine.mode.value).toBe('prose');
    expect(engine.playing.value).toBe(false);
    expect(container.querySelector('.nova-prose-stage')).not.toBeNull();
    expect(container.querySelector('.nova-split-stage')).toBeNull();
  });

  it('renders OutlineRail ticks for all headings and jumps on click', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const ticks = container.querySelectorAll('.nova-outline-tick');
    expect(ticks.length).toBe(doc.headings.length);
    expect(ticks.length).toBeGreaterThanOrEqual(3);

    const targetHeading = doc.headings[doc.headings.length - 1];
    (ticks[ticks.length - 1] as HTMLButtonElement).click();
    await flushUi();

    expect(engine.currentIndex.value).toBe(targetHeading.startToken);
    expect(engine.activeHeadingIndex.value).toBe(targetHeading.headingIndex);
  });

  it('OutlineRail on touch: a tap opens the outline (no jump, no ghost hover), a row jumps and closes, a press outside closes', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const rail = container.querySelector('.nova-outline-rail')!;
    const start = engine.currentIndex.value;
    const tick = container.querySelectorAll<HTMLButtonElement>('.nova-outline-tick');
    const touchDown = (el: Element) => {
      // jsdom has no onpointerdown, so Preact listens for 'PointerDown'
      const e = new MouseEvent('PointerDown', { bubbles: true });
      Object.defineProperty(e, 'pointerType', { value: 'touch' });
      el.dispatchEvent(e);
    };
    touchDown(tick[tick.length - 1]);
    // The browser's emulated mouse events and focus for that tap
    rail.dispatchEvent(new MouseEvent('mouseenter'));
    tick[tick.length - 1].focus();
    await flushUi();
    expect(rail.classList.contains('is-expanded')).toBe(false);
    tick[tick.length - 1].click();
    await flushUi();
    expect(rail.classList.contains('is-expanded')).toBe(true);
    expect(engine.currentIndex.value).toBe(start);

    // A row jumps and closes the card
    const items = container.querySelectorAll<HTMLButtonElement>('.nova-outline-item');
    const target = doc.headings[doc.headings.length - 1];
    touchDown(items[items.length - 1]);
    items[items.length - 1].click();
    await flushUi();
    expect(engine.currentIndex.value).toBe(target.startToken);
    expect(rail.classList.contains('is-expanded')).toBe(false);

    // Open again, then a press elsewhere closes it
    await new Promise((r) => setTimeout(r, 850));
    rail.dispatchEvent(new MouseEvent('mouseenter'));
    await flushUi();
    expect(rail.classList.contains('is-expanded')).toBe(true);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await flushUi();
    expect(rail.classList.contains('is-expanded')).toBe(false);
  });

  it('adjusts rsvpFontSize by -/+4 when RSVP is visible and proseFontSize by -/+1 when Prose is visible via [ and ]', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const shell = container.querySelector('.nova-reader-shell') as HTMLElement;
    expect(shell).not.toBeNull();

    // Currently paused in rsvp with showProseOnPause=true -> Prose stage visible -> [ / ] adjusts proseFontSize by -/+ 1
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    await flushUi();
    expect(engine.settings.value.proseFontSize).toBe(20);
    expect(shell.style.getPropertyValue('--nova-prose-size')).toBe('20px');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    await flushUi();
    expect(engine.settings.value.proseFontSize).toBe(19);
    expect(shell.style.getPropertyValue('--nova-prose-size')).toBe('19px');

    // Switch to split mode (RSVP visible) -> [ / ] adjusts rsvpFontSize by -/+ 4
    engine.setMode('split');
    await flushUi();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    await flushUi();
    expect(engine.settings.value.rsvpFontSize).toBe(52);
    expect(shell.style.getPropertyValue('--nova-rsvp-size')).toBe('52px');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    await flushUi();
    expect(engine.settings.value.rsvpFontSize).toBe(48);
    expect(shell.style.getPropertyValue('--nova-rsvp-size')).toBe('48px');
  });

  it('desktop HUD: no speed copy, no theme button; the command button says "Search commands"', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const hud = container.querySelector('.nova-top-hud') as HTMLElement;
    expect(hud.textContent).not.toContain('WPM');
    expect(hud.querySelector('.nova-theme-btn')).toBeNull();
    // Words read and time left stay
    expect(hud.querySelector('.nova-hud-words')).not.toBeNull();
    expect(hud.querySelector('.nova-hud-eta')).not.toBeNull();
    const cmd = hud.querySelector('.nova-cmd-btn') as HTMLButtonElement;
    expect(cmd.getAttribute('aria-label')).toBe('Search commands');
    expect(cmd.title).toContain('Search commands');
    expect(cmd.title).toContain('Ctrl+K');
    cmd.click();
    await flushUi();
    expect(container.querySelector('.nova-palette-input')).not.toBeNull();

    // The speed stays in the bar, where WPM key feedback lands
    const bar = container.querySelector('.nova-control-bar') as HTMLElement;
    expect(bar.querySelector('.nova-wpm-readout')?.textContent).toContain('WPM');
  });

  it('desktop bar transport: rewind sentence, play, next paragraph only', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const transport = container.querySelector('.nova-transport') as HTMLElement;
    const labels = [...transport.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Rewind sentence', 'Play', 'Next paragraph']);
  });

  it('Resume auto-scroll lives in the bar slot, sharing the cell with Your line', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const resume = () =>
      container.querySelector('.nova-control-bar .nova-line-nav-resume') as HTMLButtonElement;
    const line = container.querySelector('.nova-control-bar .nova-line-nav-line') as HTMLButtonElement;
    // Both are always in the DOM (reserved slot), hidden until needed
    expect(resume()).not.toBeNull();
    expect(line.parentElement).toBe(resume().parentElement);
    expect(resume().classList.contains('is-shown')).toBe(false);
    expect(resume().disabled).toBe(true);

    engine.setMode('guided');
    await flushUi();
    engine.play();
    await flushUi();

    const scroller = container.querySelector('.nova-prose-scroller') as HTMLElement;
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
    await flushUi();

    expect(resume().classList.contains('is-shown')).toBe(true);
    expect(resume().disabled).toBe(false);
    expect(line.classList.contains('is-shown')).toBe(false);

    resume().click();
    await flushUi();
    expect(resume().classList.contains('is-shown')).toBe(false);
    expect(engine.playing.value).toBe(true);
    engine.pause();
  });

  it('opens CommandPalette with Ctrl+K, searches document text, and jumps on Enter', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await flushUi();

    const input = container.querySelector('.nova-palette-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.value = 'telemetry';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const activeOption = container.querySelector('.nova-palette-item.is-active') as HTMLButtonElement;
    expect(activeOption).not.toBeNull();
    expect(activeOption.textContent?.toLowerCase()).toContain('telemetry');

    const backdrop = container.querySelector('.nova-palette-backdrop') as HTMLElement;
    backdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushUi();

    expect(container.querySelector('.nova-palette-dialog')).toBeNull();
    expect(doc.tokens[engine.currentIndex.value].display.toLowerCase()).toContain('telemetry');
  });

  it('bookmarks active sentence on B key and exports Obsidian Markdown grouped by heading', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const targetIdx = doc.tokens.findIndex((t) => t.display.toLowerCase().includes('telemetry'));
    expect(targetIdx).toBeGreaterThan(0);
    engine.seekToToken(targetIdx);
    await flushUi();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }));
    await flushUi();

    expect(engine.highlights.value).toHaveLength(1);
    const badge = container.querySelector('.nova-highlights-btn .nova-badge');
    expect(badge?.textContent).toBe('1');

    const md = engine.exportHighlightsMarkdown();
    expect(md).toContain('# Integration Architecture Notes');
    expect(md).toContain('## Spatial Navigation');
    expect(md).toContain('quantum telemetry');
  });

  it('handles overlay Escape closing order and capture-phase keyboard isolation', async () => {
    const onClose = vi.fn();
    const hostBubbleListener = vi.fn();
    window.addEventListener('keydown', hostBubbleListener);

    render(
      <ReaderApp engine={engine} rootNode={document} surface="overlay" onClose={onClose} />,
      container,
    );
    await flushUi();

    // Open CommandPalette -> first Escape closes palette, NOT overlay
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await flushUi();
    expect(container.querySelector('.nova-palette-dialog')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushUi();
    expect(container.querySelector('.nova-palette-dialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Next Escape calls onClose and stops propagation so host page does not see it
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushUi();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hostBubbleListener).not.toHaveBeenCalled();

    window.removeEventListener('keydown', hostBubbleListener);
  });

  it('overlay: Ctrl+F is claimed before the page or the browser sees it; Escape closes search first', async () => {
    closeSearch();
    const onClose = vi.fn();
    const pageHandler = vi.fn();
    document.body.addEventListener('keydown', pageHandler);
    engine.setMode('rsvp');
    engine.play();
    render(<ReaderApp engine={engine} rootNode={document} surface="overlay" onClose={onClose} />, container);
    await flushUi();

    const find = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(find);
    expect(find.defaultPrevented).toBe(true);
    expect(pageHandler).not.toHaveBeenCalled();
    expect(searchState.value.open).toBe(true);

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(searchState.value.open).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', pageHandler);
  });

  it('keys that belong to the text stage do nothing while RSVP is on screen, and work in Reader', async () => {
    engine.setMode('rsvp');
    engine.play();
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const j = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    document.body.dispatchEvent(j);
    expect(j.defaultPrevented).toBe(false);

    engine.pause();
    engine.setMode('prose');
    await flushUi();
    const before = engine.currentIndex.value;
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    await flushUi();
    // Shift+Down moves the focus line to the next paragraph
    expect(engine.currentIndex.value).toBeGreaterThan(before);
    const j2 = new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, cancelable: true });
    document.body.dispatchEvent(j2);
    expect(j2.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ' }));
  });

  it('supports client-ingest fallback for local Markdown files and rich HTML pastes', async () => {
    const mdFile = new File(['# Sample Note\n\nFast reading test paragraph.'], 'sample.md', {
      type: 'text/markdown',
    });
    const fileDoc = await ingestFileToDocument(mdFile);
    expect(fileDoc.meta.title).toBe('sample.md');
    expect(fileDoc.tokens.some((t) => t.display === 'paragraph.')).toBe(true);

    const pasteDoc = await ingestPasteToDocument({
      html: '<article><h1>Clipped Heading</h1><p>Rich clipboard content survives cleanly.</p></article>',
      text: 'Clipped Heading\nRich clipboard content survives cleanly.',
      title: 'Clipboard Paste',
    });
    expect(pasteDoc.meta.sourceType).toBe('paste');
    expect(pasteDoc.tokens.some((t) => t.display === 'clipboard')).toBe(true);
  });
});
