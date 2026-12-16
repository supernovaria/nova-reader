import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { InlineSpan, NovaDocument, RawBlock } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { closeHoverCard, hoverCard } from '../src/ui/cards/hover-state';
import { contentForElement, nearestReference, targetToken } from '../src/ui/cards/hover-content';
import { placeCard } from '../src/ui/cards/place';
import { ReaderApp } from '../src/ui/ReaderApp';
import { closeSearch, searchState, setSearchResults } from '../src/ui/search/search-state';

const t = (text: string, extra: Partial<InlineSpan> = {}): InlineSpan => ({ text, flags: 0, ...extra });

function paperDoc(): NovaDocument {
  const blocks: RawBlock[] = [
    { type: 'heading', level: 1, inlines: [t('Concrete Problems')] },
    {
      type: 'paragraph',
      inlines: [
        t('Agents can break a vase'),
        t('2', { flags: 16, footnoteId: 'fn2' }),
        t(' while cleaning, as shown in prior work [2] and in '),
        t('Figure 1', { linkUrl: '#S1.F1' }),
        t('. Read more at '),
        t('the blog', { linkUrl: 'https://example.org/post' }),
        t('.'),
      ],
    },
    { type: 'figure', src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', alt: '', captionText: 'Figure 1: A robot and a vase.' },
    { type: 'paragraph', inlines: [t('A second paragraph mentions the vase again for search.')] },
    { type: 'heading', level: 2, inlines: [t('References')] },
    { type: 'list-item', ordered: true, index: 1, depth: 0, inlines: [t('[1] Ada Lovelace. Notes, 1843')] },
    { type: 'list-item', ordered: true, index: 2, depth: 0, inlines: [t('[2] Dario Amodei et al. Concrete Problems in AI Safety, 2016')] },
  ];
  return assembleDocument({
    meta: { sourceType: 'webpage', title: 'Concrete Problems', url: 'https://example.org/paper' },
    blocks,
    footnotes: { fn2: { id: 'fn2', label: '2', text: 'The vase stands in for any side effect.' } },
    anchors: { 'S1.F1': 2 },
  });
}

describe('card placement', () => {
  const box = (left: number, top: number, w = 20, h = 16) => ({ left, top, right: left + w, bottom: top + h });

  it('goes below its marker, above when there is no room below, and stays on screen', () => {
    expect(placeCard(box(100, 100), 300, 120, 1000, 800)).toEqual({ left: 100, top: 124, side: 'below' });
    expect(placeCard(box(100, 700), 300, 120, 1000, 800)).toEqual({ left: 100, top: 572, side: 'above' });
    expect(placeCard(box(900, 100), 300, 120, 1000, 800).left).toBe(1000 - 300 - 12);
    expect(placeCard(box(-50, 100), 300, 120, 1000, 800).left).toBe(12);
  });

  it('takes the roomier side when neither fits, and centres without a marker', () => {
    const tall = placeCard(box(100, 300), 300, 700, 1000, 800);
    expect(tall.top).toBeGreaterThanOrEqual(12);
    expect(placeCard(null, 300, 120, 1000, 800)).toEqual({ left: 350, top: 144, side: 'center' });
    // Narrower view than the card: pinned to the margin
    expect(placeCard(box(10, 10), 500, 100, 300, 800).left).toBe(12);
  });
});

describe('card content', () => {
  it('builds footnote, citation, figure and external link cards', () => {
    const doc = paperDoc();
    const fn = document.createElement('sup');
    fn.setAttribute('data-footnote-id', 'fn2');
    expect(contentForElement(doc, fn)?.content).toEqual({ kind: 'footnote', label: '2', text: 'The vase stands in for any side effect.' });

    const cite = document.createElement('sup');
    cite.setAttribute('data-cite-text', '[2]');
    const citeCard = contentForElement(doc, cite)!.content;
    expect(citeCard.kind).toBe('citation');
    if (citeCard.kind === 'citation') expect(citeCard.entries[0].text).toMatch(/^Dario Amodei/);
    expect(targetToken(doc, citeCard)).toBe((doc.blocks[6] as { startToken: number }).startToken);

    const fig = document.createElement('a');
    fig.setAttribute('href', '#S1.F1');
    const figCard = contentForElement(doc, fig)!.content;
    expect(figCard.kind).toBe('figure');
    expect(targetToken(doc, figCard)).toBe((doc.blocks[2] as { tokenIndex: number }).tokenIndex);

    const ext = document.createElement('a');
    ext.setAttribute('href', 'https://example.org/post');
    expect(contentForElement(doc, ext)?.content).toEqual({ kind: 'link', url: 'https://example.org/post' });
  });

  it('shows the citation itself when the reference list has no entry', () => {
    const doc = paperDoc();
    const cite = document.createElement('sup');
    cite.setAttribute('data-cite-text', '(Nobody, 1999)');
    const card = contentForElement(doc, cite)!.content;
    expect(card).toEqual({ kind: 'citation', entries: [{ label: '', text: 'Nobody, 1999' }] });
    expect(targetToken(doc, card)).toBeNull();
  });

  it('finds the nearest reference-like spot to a token', () => {
    const doc = paperDoc();
    const near = nearestReference(doc, 0)!;
    expect(near.content.kind).toBe('footnote');
    const citeTok = doc.tokens.findIndex((x) => x.display === '[2]');
    expect(nearestReference(doc, citeTok)!.content.kind).toBe('citation');
  });
});

/** jsdom has no PointerEvent; the layer only reads type, target and relatedTarget */
function pointer(type: string, init: MouseEventInit = {}): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init });
}

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

describe('cards and search in the reader', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn();
    if (!Range.prototype.getClientRects) Range.prototype.getClientRects = (() => [] as unknown as DOMRectList);
    if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });
    }
  });

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', defaultMode: 'prose', hoverCards: true, hoverCardDelayMs: 50 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    await engine.loadDocument(paperDoc(), 0);
    engine.setMode('prose');
  });

  afterEach(async () => {
    closeHoverCard();
    closeSearch();
    setSearchResults('', [], -1);
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  it('hovering a footnote marker opens its card after the delay; leaving closes it', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const marker = container.querySelector('[data-footnote-id="fn2"]') as HTMLElement;
    expect(marker).not.toBeNull();
    marker.dispatchEvent(pointer('pointerover'));
    expect(container.querySelector('.nova-hover-card')).toBeNull();
    await new Promise((r) => setTimeout(r, 80));
    await flushUi();
    const card = container.querySelector('.nova-hover-card') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('The vase stands in');
    expect(card.textContent).toContain('Footnote 2');

    marker.dispatchEvent(pointer('pointerout', { relatedTarget: document.body }));
    await new Promise((r) => setTimeout(r, 220));
    await flushUi();
    expect(container.querySelector('.nova-hover-card')).toBeNull();
  });

  it('a click pins the card even with cards off; Escape closes it', async () => {
    updateSettings({ hoverCards: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const marker = container.querySelector('[data-footnote-id="fn2"]') as HTMLElement;
    marker.dispatchEvent(pointer('pointerover'));
    await new Promise((r) => setTimeout(r, 80));
    expect(hoverCard.value).toBeNull();

    marker.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushUi();
    expect(hoverCard.value?.pinned).toBe(true);
    expect(container.querySelector('.nova-hover-card')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushUi();
    expect(container.querySelector('.nova-hover-card')).toBeNull();
  });

  it("'i' opens the card for the nearest reference and closes it again", async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
    await flushUi();
    expect(hoverCard.value?.content.kind).toBe('footnote');
    expect(hoverCard.value?.via).toBe('key');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
    await flushUi();
    expect(hoverCard.value).toBeNull();
  });

  it('Ctrl+F opens search; typing counts matches; Enter steps; Escape closes and leaves the line', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const lineBefore = engine.currentIndex.value;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
    await flushUi();
    const input = container.querySelector('.nova-search-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    input.value = 'vase';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();
    // Paragraph 1, the caption, paragraph 2, and the footnote
    expect(searchState.value.hits.length).toBe(4);
    expect(container.querySelector('.nova-search-count')?.textContent).toBe('1 of 4');
    expect(container.querySelectorAll('.nova-search-row').length).toBe(4);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flushUi();
    expect(container.querySelector('.nova-search-count')?.textContent).toBe('2 of 4');
    expect(container.querySelector('.nova-search-row.is-active')?.getAttribute('data-hit')).toBe('1');
    // Reader: search only looks; your line stays
    expect(engine.currentIndex.value).toBe(lineBefore);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushUi();
    expect(container.querySelector('.nova-search-panel')).toBeNull();
    expect(engine.currentIndex.value).toBe(lineBefore);
  });

  it('RSVP: Enter on a result moves the cursor there', async () => {
    engine.setMode('rsvp');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
    await flushUi();
    const input = container.querySelector('.nova-search-input') as HTMLInputElement;
    input.value = 'second paragraph';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();
    // Typing does not move the RSVP word
    expect(engine.currentIndex.value).toBe(0);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flushUi();
    expect(engine.doc.value!.tokens[engine.currentIndex.value].display.toLowerCase()).toBe('second');
  });
});
