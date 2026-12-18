import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { InlineSpan, NovaDocument, RawBlock } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { closeHoverCard, hoverCard } from '../src/ui/cards/hover-state';
import { ReaderApp } from '../src/ui/ReaderApp';
import { TouchGesture, inWakeEdge, touchZone, type GestureOptions } from '../src/ui/touch/gesture';

const CFG = { slopPx: 10, holdMs: 200, longPressMs: 450, swipeStepPx: 40 };
const PACED_PLAYING: GestureOptions = { hold: true, swipe: true, longPress: false };
const PACED_PAUSED: GestureOptions = { hold: false, swipe: true, longPress: true };
const READER: GestureOptions = { hold: false, swipe: false, longPress: true };

describe('touch gesture recognition', () => {
  it('a quick release is a tap', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 200, 0, PACED_PLAYING);
    expect(g.move(104, 203, 50)).toEqual([]);
    expect(g.up(104, 203, 120)).toEqual([{ type: 'tap', x: 104, y: 203 }]);
    expect(g.active).toBe(false);
  });

  it('holding while playing freezes until release (no tap)', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 200, 0, PACED_PLAYING);
    expect(g.nextDeadline()).toBe(200);
    expect(g.timeout(150)).toEqual([]);
    expect(g.timeout(200)).toEqual([{ type: 'holdStart' }]);
    expect(g.nextDeadline()).toBeNull();
    // Dragging up or down while held stays a hold
    expect(g.move(100, 260, 400)).toEqual([]);
    expect(g.up(100, 260, 900)).toEqual([{ type: 'holdEnd' }]);
  });

  it('a hold interrupted by the browser still ends', () => {
    const g = new TouchGesture(CFG);
    g.down(0, 0, 0, PACED_PLAYING);
    g.timeout(250);
    expect(g.cancel()).toEqual([{ type: 'holdEnd' }]);
    g.down(0, 0, 0, PACED_PLAYING);
    expect(g.cancel()).toEqual([]);
  });

  it('a long press (when not holding) reports once and is not a tap', () => {
    const g = new TouchGesture(CFG);
    g.down(50, 60, 1000, READER);
    expect(g.nextDeadline()).toBe(1450);
    expect(g.timeout(1449)).toEqual([]);
    expect(g.timeout(1450)).toEqual([{ type: 'longPress', x: 50, y: 60 }]);
    expect(g.timeout(2000)).toEqual([]);
    expect(g.up(50, 60, 2100)).toEqual([]);
  });

  it('a late timer fires before the move that follows it', () => {
    const g = new TouchGesture(CFG);
    g.down(0, 0, 0, READER);
    expect(g.move(2, 2, 600)).toEqual([{ type: 'longPress', x: 0, y: 0 }]);
  });

  it('a sideways swipe reports one speed step per 40 px, signed, incrementally', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, PACED_PAUSED);
    expect(g.move(115, 302, 20)).toEqual([]); // past the slop, under one step
    expect(g.move(141, 302, 40)).toEqual([{ type: 'swipeStep', steps: 1 }]);
    expect(g.move(225, 305, 60)).toEqual([{ type: 'swipeStep', steps: 2 }]);
    expect(g.move(150, 305, 80)).toEqual([{ type: 'swipeStep', steps: -2 }]);
    expect(g.move(20, 305, 100)).toEqual([{ type: 'swipeStep', steps: -3 }]);
    expect(g.up(20, 305, 120)).toEqual([]);
  });

  it('hold then swipe keeps the freeze and changes speed (v1)', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, PACED_PLAYING);
    expect(g.timeout(200)).toEqual([{ type: 'holdStart' }]);
    expect(g.move(190, 300, 300)).toEqual([{ type: 'swipeStep', steps: 2 }]);
    expect(g.up(190, 300, 400)).toEqual([{ type: 'holdEnd' }]);
  });

  it('a vertical drag is a scroll: nothing is reported, and no swipe without the option', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, PACED_PAUSED);
    expect(g.move(103, 260, 30)).toEqual([]);
    expect(g.move(200, 200, 60)).toEqual([]);
    expect(g.timeout(600)).toEqual([]);
    expect(g.up(200, 200, 700)).toEqual([]);

    g.down(100, 300, 0, READER);
    expect(g.move(200, 300, 30)).toEqual([]);
    expect(g.up(200, 300, 60)).toEqual([]);
  });
});

describe('touch zones', () => {
  it('sorts targets into card, chrome, stage controls, stage and other', () => {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="nova-top-hud"><button id="hud">x</button></div>
      <div class="nova-prose-stage"><article><p id="p">word</p><button id="btn">b</button>
        <div class="nova-hover-card"><a id="cardlink" href="#">l</a></div></article></div>
      <div class="nova-settings-sheet"><span id="sheet">s</span></div>`;
    const q = (id: string) => host.querySelector(`#${id}`);
    expect(touchZone(q('hud'))).toBe('chrome');
    expect(touchZone(q('p'))).toBe('stage');
    expect(touchZone(q('btn'))).toBe('control');
    expect(touchZone(q('cardlink'))).toBe('card');
    expect(touchZone(q('sheet'))).toBe('other');
    expect(touchZone(null)).toBe('other');
  });

  it('wakes near the top and bottom edges only', () => {
    expect(inWakeEdge(40, 844)).toBe(true);
    expect(inWakeEdge(400, 844)).toBe(false);
    expect(inWakeEdge(800, 844)).toBe(true);
  });
});

// ---- In the reader (jsdom) -------------------------------------------------

const t = (text: string, extra: Partial<InlineSpan> = {}): InlineSpan => ({ text, flags: 0, ...extra });

function doc(): NovaDocument {
  const blocks: RawBlock[] = [
    { type: 'heading', level: 1, inlines: [t('Touch test')] },
    {
      type: 'paragraph',
      inlines: [t('Agents can break a vase'), t('2', { flags: 16, footnoteId: 'fn2' }), t(' while cleaning the room today.')],
    },
    { type: 'paragraph', inlines: [t('A second paragraph with a few more words to read.')] },
  ];
  return assembleDocument({
    meta: { sourceType: 'webpage', title: 'Touch test', url: 'https://example.org/paper' },
    blocks,
    footnotes: { fn2: { id: 'fn2', label: '2', text: 'The vase stands in for any side effect.' } },
  });
}

/** jsdom has no PointerEvent: a MouseEvent with the pointer fields the hook reads */
function touch(el: Element, type: string, x = 200, y = 400, pointerType = 'touch'): void {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y });
  Object.defineProperties(e, {
    pointerType: { value: pointerType },
    pointerId: { value: pointerType === 'touch' ? 7 : 1 },
    isPrimary: { value: true },
  });
  el.dispatchEvent(e);
}

function tapOn(el: Element, x = 200, y = 400): boolean {
  touch(el, 'pointerdown', x, y);
  touch(el, 'pointerup', x, y);
  // The browser's click after a tap; false when something cancelled it
  return el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
}

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

describe('touch in the reader', () => {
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
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', defaultMode: 'guided', hoverCards: true, wpm: 300, wpmStep: 25 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    await engine.loadDocument(doc(), 0);
    engine.setMode('guided');
  });

  afterEach(async () => {
    closeHoverCard();
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  const paragraph = () => container.querySelector('.nova-prose-article p, .nova-prose-article [data-block-id="1"]') as HTMLElement;

  it('Guided: a tap on the text plays and pauses, and its click never reaches the stage', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const p = paragraph();
    expect(p).not.toBeNull();
    expect(engine.playing.value).toBe(false);
    expect(tapOn(p)).toBe(false);
    expect(engine.playing.value).toBe(true);
    expect(tapOn(p)).toBe(false);
    expect(engine.playing.value).toBe(false);
  });

  it('a mouse click is left alone (no play / pause)', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const p = paragraph();
    touch(p, 'pointerdown', 200, 400, 'mouse');
    touch(p, 'pointerup', 200, 400, 'mouse');
    expect(p.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
    expect(engine.playing.value).toBe(false);
  });

  it('a sideways swipe changes the speed by one step per 40 px', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const p = paragraph();
    touch(p, 'pointerdown', 100, 400);
    touch(p, 'pointermove', 150, 402);
    touch(p, 'pointermove', 225, 404);
    touch(p, 'pointerup', 225, 404);
    expect(engine.settings.value.wpm).toBe(300 + 3 * 25);
    touch(p, 'pointerdown', 300, 400);
    touch(p, 'pointermove', 215, 400);
    touch(p, 'pointerup', 215, 400);
    expect(engine.settings.value.wpm).toBe(300 + 25);
    expect(engine.playing.value).toBe(false);
  });

  it('holding while playing freezes; release resumes', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    engine.play();
    await flushUi();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const p = paragraph();
      touch(p, 'pointerdown');
      vi.advanceTimersByTime(250);
      expect(engine.playing.value).toBe(false);
      touch(p, 'pointerup');
      expect(engine.playing.value).toBe(true);
    } finally {
      engine.pause();
      vi.useRealTimers();
    }
  });

  it('a long press opens the context menu; the touch then never plays', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const p = paragraph();
      touch(p, 'pointerdown');
      vi.advanceTimersByTime(500);
      touch(p, 'pointerup');
      expect(p.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false);
      vi.useRealTimers();
      await flushUi();
      expect(container.querySelector('.nova-context-menu')).not.toBeNull();
      expect(engine.playing.value).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a tap on a footnote opens its card; a tap elsewhere only closes it', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const marker = container.querySelector('[data-footnote-id="fn2"]') as HTMLElement;
    expect(tapOn(marker)).toBe(false);
    await flushUi();
    expect(hoverCard.value?.pinned).toBe(true);
    expect(container.querySelector('.nova-hover-card')?.textContent).toContain('The vase stands in');
    expect(engine.playing.value).toBe(false);

    expect(tapOn(paragraph())).toBe(false);
    await flushUi();
    expect(container.querySelector('.nova-hover-card')).toBeNull();
    expect(engine.playing.value).toBe(false);
  });

  /** The calm rules that matter here, in the shape of shell.css (jsdom has no stylesheet) */
  const withCalmCss = (): HTMLStyleElement => {
    const style = document.createElement('style');
    style.textContent = `
      .nova-reader-shell[data-nova-calm="true"] .nova-control-bar { opacity: 0.08; }
      .nova-reader-shell[data-nova-calm="true"] .nova-control-bar:focus-within { opacity: 1; }`;
    document.head.appendChild(style);
    return style;
  };

  it('a tap on the faded chrome only wakes it', async () => {
    const style = withCalmCss();
    onTestFinished(() => style.remove());
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    engine.play();
    await flushUi();
    const shell = container.querySelector('.nova-reader-shell') as HTMLElement;
    expect(shell.getAttribute('data-nova-calm')).toBe('true');
    const button = container.querySelector('.nova-control-bar button') as HTMLButtonElement;
    const onClick = vi.fn();
    button.addEventListener('click', onClick);
    expect(tapOn(button)).toBe(false);
    await flushUi();
    expect(onClick).not.toHaveBeenCalled();
    expect(shell.getAttribute('data-nova-calm')).toBeNull();
    expect(engine.playing.value).toBe(true);
    // Awake: the next tap presses the button
    tapOn(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    engine.pause();
  });

  it('paused with the bar still shown, the first tap on Play plays (calm or not)', async () => {
    const style = withCalmCss();
    onTestFinished(() => style.remove());
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      // A mouse move re-arms the idle timer under the fake clock
      touch(paragraph(), 'pointermove', 200, 400, 'mouse');
      const play = container.querySelector('.nova-transport .nova-play-btn') as HTMLButtonElement;
      play.focus();
      // The pointer rests: the shell turns calm, but the focused bar stays fully drawn
      vi.advanceTimersByTime(2500);
      vi.useRealTimers();
      await flushUi();
      const shell = container.querySelector('.nova-reader-shell') as HTMLElement;
      expect(shell.getAttribute('data-nova-calm')).toBe('true');
      expect(engine.playing.value).toBe(false);
      expect(tapOn(play)).toBe(true);
      expect(engine.playing.value).toBe(true);
    } finally {
      vi.useRealTimers();
      engine.pause();
    }
  });

  it('Reader: a tap on empty space toggles the chrome instead of acting', async () => {
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const shell = container.querySelector('.nova-reader-shell') as HTMLElement;
    const stage = container.querySelector('.nova-prose-scroller') as HTMLElement;
    // jsdom has no layout: no word is under any point
    expect(tapOn(stage)).toBe(false);
    await flushUi();
    expect(shell.getAttribute('data-nova-calm')).toBe('true');
    expect(tapOn(stage)).toBe(false);
    await flushUi();
    expect(shell.getAttribute('data-nova-calm')).toBeNull();
  });
  it('Reader: a tap on a figure opens the figure viewer (its click is not swallowed)', async () => {
    await engine.loadDocument(
      assembleDocument({
        meta: { sourceType: 'webpage', title: 'Figures', url: 'https://example.org/f' },
        blocks: [
          { type: 'paragraph', inlines: [t('Some words before the figure.')] },
          { type: 'figure', src: 'https://example.org/a.png', alt: 'A plot' },
          { type: 'paragraph', inlines: [t('Some words after the figure.')] },
        ],
        footnotes: {},
      }),
      0,
    );
    engine.setMode('prose');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const img = container.querySelector('.nova-figure img') as HTMLElement;
    expect(img).not.toBeNull();
    expect(tapOn(img)).toBe(true);
    await flushUi();
    expect(container.querySelector('.nova-media-img-viewport')).not.toBeNull();
  });
});
