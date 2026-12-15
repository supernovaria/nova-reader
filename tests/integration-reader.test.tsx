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
import { ReaderApp } from '../src/ui/ReaderApp';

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

  it('toggles theme via TopHud button and updates data-nova-theme', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    const shell = container.querySelector('.nova-reader-shell') as HTMLElement;
    expect(shell.getAttribute('data-nova-theme')).toBe('light');

    const themeBtn = container.querySelector('.nova-theme-btn') as HTMLButtonElement;
    expect(themeBtn).not.toBeNull();
    themeBtn.click();
    await flushUi();

    expect(engine.settings.value.theme).toBe('dark');
    expect(shell.getAttribute('data-nova-theme')).toBe('dark');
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
