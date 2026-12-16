import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { DocSection, NovaDocument } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { ProseStage } from '../src/ui/ProseStage';
import { mapBlocksToHiddenSections, sectionSizeLabel } from '../src/ui/prose/collapsed-section';
import { installContractPeek } from './helpers/contract-peek';

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

const filler = '<p>Filler sentence to pass the minimum word thresholds for extraction here.</p>'.repeat(6);

function buildDoc(): NovaDocument {
  const html = `<html><head><title>P</title></head><body><article><h1>P</h1>${filler}
    <p>We show results in <a href="#S2.F1">Figure 1</a> clearly.</p>${filler}
    <figure id="S2.F1"><img src="https://example.com/main.png"><figcaption>Figure 1: Accuracy across sizes.</figcaption></figure>
    ${filler}
    <h2>References</h2>
    <p>Smith, J. A study of careful reading. 2020.</p>
    <p>Jones, K. Another study of attention. 2019.</p>
    </article></body></html>`;
  return assembleDocument(ingestHtml(html, { url: 'https://example.com/p', title: 'P', sourceType: 'webpage' }));
}

/** The engine stream fills backSections from the document; here we set one by hand. */
function setBackSections(engine: ReaderEngine, sections: DocSection[]): void {
  (engine as unknown as { _backSections: { value: readonly DocSection[] } })._backSections.value = sections;
}

function referencesSection(doc: NovaDocument): DocSection {
  const heading = doc.blocks.find((b) => b.type === 'heading' && 'inlines' in b && b.inlines.some((s) => s.text.includes('References')));
  if (!heading || !('startToken' in heading)) throw new Error('no references heading');
  return {
    id: 'sec-refs',
    kind: 'references',
    title: 'References',
    startToken: heading.startToken,
    endToken: doc.tokens.length,
    words: doc.tokens.length - heading.startToken,
  };
}

describe('ProseStage v3 (Reader stage stream)', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;
  let doc: NovaDocument;

  beforeAll(() => {
    if (typeof Range !== 'undefined') {
      if (!Range.prototype.getClientRects) Range.prototype.getClientRects = (() => [] as unknown as DOMRectList);
      if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    }
  });

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', proseFontSize: 19 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    doc = buildDoc();
    await engine.loadDocument(doc, 0);
    installContractPeek(engine);
    engine.setMode('prose');
  });

  afterEach(async () => {
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
    vi.restoreAllMocks();
  });

  it('a link jump and its Go back leave line focus, cursor and reading position alone', async () => {
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();
    engine.seekToToken(5);
    engine.setReadingPosition(7);
    await flushUi();

    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href]')).find((a) =>
      a.textContent?.includes('Figure'),
    )!;
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await flushUi();
    expect(engine.backStack.value).toHaveLength(1);
    expect(engine.backStack.value[0].reason).toBe('link');
    expect(engine.viewRequest.value?.type).toBe('peek');

    // The view moving (scroll events from the jump) does not drag the reading position along
    container.querySelector('.nova-prose-scroller')!.dispatchEvent(new Event('scroll'));
    await flushUi();
    expect(engine.currentIndex.value).toBe(5);
    expect(engine.readingPosition.value).toBe(7);

    engine.goBack();
    await flushUi();
    container.querySelector('.nova-prose-scroller')!.dispatchEvent(new Event('scroll'));
    await flushUi();
    expect(engine.backStack.value).toHaveLength(0);
    expect(engine.currentIndex.value).toBe(5);
    expect(engine.readingPosition.value).toBe(7);
  });

  it('scrolling yourself after a jump lets the reading position follow the view again', async () => {
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();
    engine.setReadingPosition(7);
    engine.peek(doc.tokens.length - 3, 'search', { endToken: doc.tokens.length - 3 });
    await flushUi();
    const scroller = container.querySelector('.nova-prose-scroller')!;
    scroller.dispatchEvent(new Event('scroll'));
    await flushUi();
    expect(engine.readingPosition.value).toBe(7);
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    scroller.dispatchEvent(new Event('scroll'));
    await flushUi();
    // jsdom has no layout, so the reading line resolves to the first token on screen
    expect(engine.readingPosition.value).not.toBe(7);
  });

  it('collapsed back matter renders as one stub line that expands in place', async () => {
    updateSettings({ collapseReferences: true });
    const sec = referencesSection(doc);
    setBackSections(engine, [sec]);
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();

    const stubs = container.querySelectorAll('.nova-collapsed-section');
    expect(stubs).toHaveLength(1);
    expect(stubs[0].textContent).toContain('References');
    expect(stubs[0].textContent).toContain('2 entries');
    expect(container.textContent).not.toContain('Smith, J.');

    stubs[0].querySelector<HTMLButtonElement>('button')!.click();
    await flushUi();
    expect(container.querySelector('.nova-collapsed-section')).toBeNull();
    expect(container.textContent).toContain('Smith, J.');
  });

  it('a jump into a collapsed section expands it first', async () => {
    updateSettings({ collapseReferences: true });
    const sec = referencesSection(doc);
    setBackSections(engine, [sec]);
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();
    expect(engine.hiddenSections.value).toHaveLength(1);
    engine.peek(sec.startToken + 2, 'search', { endToken: sec.startToken + 3 });
    await flushUi();
    expect(engine.hiddenSections.value).toHaveLength(0);
    expect(container.textContent).toContain('Smith, J.');
  });

  it('letter and word spacing reach the reading text as CSS variables', async () => {
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();
    updateSettings({ letterSpacingEm: 0.05, wordSpacingEm: 0.2, lineFocusBarWidth: 5 });
    await flushUi();
    const stage = container.querySelector<HTMLElement>('.nova-prose-stage')!;
    expect(stage.style.getPropertyValue('--nova-letter-spacing')).toBe('0.05em');
    expect(stage.style.getPropertyValue('--nova-word-spacing')).toBe('0.2em');
    expect(stage.style.getPropertyValue('--nova-line-bar-w')).toBe('5px');
  });

  it('marks the edge fade and line style on the stage, not on the Split strip', async () => {
    render(<ProseStage engine={engine} rootNode={document} />, container);
    await flushUi();
    const stage = container.querySelector<HTMLElement>('.nova-prose-stage')!;
    expect(stage.dataset.edgeFade).toBe('true');
    expect(stage.dataset.lineStyle).toBe('bar');
    updateSettings({ readerEdgeFade: false });
    await flushUi();
    expect(stage.dataset.edgeFade).toBeUndefined();

    render(null, container);
    updateSettings({ readerEdgeFade: true });
    render(<ProseStage engine={engine} rootNode={document} compactStrip />, container);
    await flushUi();
    expect(container.querySelector<HTMLElement>('.nova-prose-stage')!.dataset.edgeFade).toBeUndefined();
  });

  it('hover previews carry typed card content and respect the off switch', async () => {
    const onShowPreview = vi.fn();
    render(<ProseStage engine={engine} rootNode={document} onShowPreview={onShowPreview} />, container);
    await flushUi();
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href]')).find((a) =>
      a.textContent?.includes('Figure'),
    )!;
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const info = onShowPreview.mock.calls.at(-1)?.[0];
    expect(info?.content?.kind).toBe('figure');
    expect(info?.content?.caption).toContain('Accuracy');

    onShowPreview.mockClear();
    link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    updateSettings({ hoverCards: false });
    await flushUi();
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(onShowPreview.mock.calls.some((c) => c[0] !== null)).toBe(false);
  });

  it('maps blocks to collapsed sections and sizes them', () => {
    const sec = referencesSection(doc);
    const map = mapBlocksToHiddenSections(doc.blocks, [sec]);
    const inSection = doc.blocks.filter((b) => map.has(b.id));
    expect(inSection.length).toBe(3); // heading + two entries
    expect(sectionSizeLabel(doc, sec)).toBe('2 entries');
    expect(sectionSizeLabel(doc, { ...sec, kind: 'appendix', words: 1240 })).toBe(`${(1240).toLocaleString()} words`);
  });
});
