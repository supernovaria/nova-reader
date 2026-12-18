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
import {
  ratchetSteps,
  repeatIntervalMs,
  REPEAT_MIN_MS,
  sideOf,
  TouchGesture,
  inWakeEdge,
  touchZone,
  type GestureConfig,
  type GestureOptions,
} from '../src/ui/touch/gesture';

const CFG: GestureConfig = { slopPx: 10, holdMs: 200, longPressMs: 450, speedStepPx: 30, scrubStepPx: 40, repeatDelayMs: 400 };
/** RSVP word area, playing: hold = peek, vertical drag = speed */
const RSVP_PLAYING: GestureOptions = { hold: true, longPress: false, speedDrag: true, scrub: false, side: 0 };
/** RSVP word area, paused, centre third */
const RSVP_PAUSED: GestureOptions = { hold: false, longPress: true, speedDrag: true, scrub: true, side: 0 };
const RSVP_PAUSED_RIGHT: GestureOptions = { ...RSVP_PAUSED, side: 1 };
const RSVP_PAUSED_LEFT: GestureOptions = { ...RSVP_PAUSED, side: -1 };
/** Guided text, paused: no speed drag (vertical scrolls), sideways scrubs */
const GUIDED_PAUSED: GestureOptions = { hold: false, longPress: true, speedDrag: false, scrub: true, side: 0 };
const GUIDED_PLAYING: GestureOptions = { hold: true, longPress: false, speedDrag: false, scrub: false, side: 0 };
const READER: GestureOptions = { hold: false, longPress: true, speedDrag: false, scrub: false, side: 0 };

describe('touch gesture recognition', () => {
  it('a quick release is a tap', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 200, 0, RSVP_PLAYING);
    expect(g.move(104, 203, 50)).toEqual([]);
    expect(g.up(104, 203, 120)).toEqual([{ type: 'tap', x: 104, y: 203 }]);
    expect(g.active).toBe(false);
  });

  it('holding while playing peeks until release (no tap)', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 200, 0, GUIDED_PLAYING);
    expect(g.nextDeadline()).toBe(200);
    expect(g.timeout(150)).toEqual([]);
    expect(g.timeout(200)).toEqual([{ type: 'holdStart' }]);
    expect(g.nextDeadline()).toBeNull();
    // Without the speed drag, dragging while held stays a hold
    expect(g.move(100, 260, 400)).toEqual([]);
    expect(g.up(100, 260, 900)).toEqual([{ type: 'holdEnd' }]);
  });

  it('a hold interrupted by the browser still ends', () => {
    const g = new TouchGesture(CFG);
    g.down(0, 0, 0, RSVP_PLAYING);
    g.timeout(250);
    expect(g.cancel()).toEqual([{ type: 'holdEnd' }]);
    g.down(0, 0, 0, RSVP_PLAYING);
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

  it('speed drag is a ratchet: one step per 30 px from the press, up = faster, incrementally', () => {
    const g = new TouchGesture(CFG);
    g.down(200, 500, 0, RSVP_PLAYING);
    expect(g.move(202, 485, 20)).toEqual([{ type: 'speedStart' }]); // past the slop, under a notch
    expect(g.move(202, 469, 40)).toEqual([{ type: 'speedStep', steps: 1 }]);
    expect(g.move(204, 410, 60)).toEqual([{ type: 'speedStep', steps: 2 }]); // 90 px: 3 notches
    expect(g.move(204, 440, 80)).toEqual([{ type: 'speedStep', steps: -1 }]);
    expect(g.move(204, 560, 100)).toEqual([{ type: 'speedStep', steps: -4 }]);
    expect(g.up(204, 560, 120)).toEqual([{ type: 'speedEnd', steps: -2 }]);
    // The next stroke starts from zero again (no fixed scale)
    g.down(200, 500, 200, RSVP_PLAYING);
    expect(g.move(200, 410, 220)).toEqual([{ type: 'speedStart' }, { type: 'speedStep', steps: 3 }]);
    expect(g.up(200, 410, 240)).toEqual([{ type: 'speedEnd', steps: 3 }]);
  });

  it('peek then drag up changes speed and keeps the peek until release', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, RSVP_PLAYING);
    expect(g.timeout(200)).toEqual([{ type: 'holdStart' }]);
    expect(g.move(100, 240, 300)).toEqual([{ type: 'speedStart' }, { type: 'speedStep', steps: 2 }]);
    expect(g.up(100, 240, 400)).toEqual([{ type: 'speedEnd', steps: 2 }, { type: 'holdEnd' }]);
  });

  it('playing: a sideways drag does nothing (no speed, no scrub)', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, RSVP_PLAYING);
    expect(g.move(200, 305, 30)).toEqual([]);
    expect(g.up(200, 305, 60)).toEqual([]);
  });

  it('paused: dragging the text sideways scrubs one word per 40 px (left = forward)', () => {
    const g = new TouchGesture(CFG);
    g.down(300, 400, 0, RSVP_PAUSED);
    expect(g.move(285, 402, 20)).toEqual([]); // past the slop, under a word
    expect(g.move(259, 402, 40)).toEqual([{ type: 'wordStep', steps: 1, via: 'scrub' }]);
    expect(g.move(180, 405, 60)).toEqual([{ type: 'wordStep', steps: 2, via: 'scrub' }]); // 120 px: 3 words
    expect(g.move(330, 405, 80)).toEqual([{ type: 'wordStep', steps: -3, via: 'scrub' }]);
    expect(g.up(330, 405, 100)).toEqual([{ type: 'wordNavEnd', steps: 0, via: 'scrub' }]);
  });

  it('paused: a vertical drag on the word changes speed; on Guided text it is a scroll', () => {
    const g = new TouchGesture(CFG);
    g.down(200, 400, 0, RSVP_PAUSED);
    expect(g.move(203, 340, 30)).toEqual([{ type: 'speedStart' }, { type: 'speedStep', steps: 2 }]);
    expect(g.up(203, 340, 60)).toEqual([{ type: 'speedEnd', steps: 2 }]);

    g.down(200, 400, 0, GUIDED_PAUSED);
    expect(g.move(203, 340, 30)).toEqual([]);
    expect(g.move(300, 340, 60)).toEqual([]); // decided: a scroll, sideways later does not scrub
    expect(g.up(300, 340, 90)).toEqual([]);
  });

  it('paused: a tap on a side third steps one word instead of playing', () => {
    const g = new TouchGesture(CFG);
    g.down(380, 400, 0, RSVP_PAUSED_RIGHT);
    expect(g.up(380, 400, 120)).toEqual([
      { type: 'wordStep', steps: 1, via: 'side' },
      { type: 'wordNavEnd', steps: 1, via: 'side' },
    ]);
    g.down(20, 400, 0, RSVP_PAUSED_LEFT);
    expect(g.up(20, 400, 120)).toEqual([
      { type: 'wordStep', steps: -1, via: 'side' },
      { type: 'wordNavEnd', steps: -1, via: 'side' },
    ]);
    // The centre third is a tap (plays)
    g.down(200, 400, 0, RSVP_PAUSED);
    expect(g.up(200, 400, 120)).toEqual([{ type: 'tap', x: 200, y: 400 }]);
  });

  it('paused: holding a side keeps stepping, gently accelerating; no long-press menu there', () => {
    const g = new TouchGesture(CFG);
    g.down(380, 400, 0, RSVP_PAUSED_RIGHT);
    expect(g.nextDeadline()).toBe(400);
    expect(g.timeout(399)).toEqual([]);
    expect(g.timeout(400)).toEqual([{ type: 'wordStep', steps: 1, via: 'side' }]);
    expect(g.nextDeadline()).toBe(400 + 280);
    expect(g.timeout(680)).toEqual([{ type: 'wordStep', steps: 1, via: 'side' }]);
    expect(g.nextDeadline()).toBe(680 + 238);
    // A late timer catches up in one report
    expect(g.timeout(1200)).toEqual([{ type: 'wordStep', steps: 2, via: 'side' }]);
    // Small wobbles of the finger do not stop it
    expect(g.move(395, 420, 1310)).toEqual([]);
    expect(g.up(395, 420, 1320)).toEqual([{ type: 'wordNavEnd', steps: 4, via: 'side' }]);
  });

  it('paused: a side press that turns into a drag scrubs or changes speed instead', () => {
    const g = new TouchGesture(CFG);
    g.down(380, 400, 0, RSVP_PAUSED_RIGHT);
    expect(g.move(300, 400, 100)).toEqual([{ type: 'wordStep', steps: 2, via: 'scrub' }]);
    expect(g.timeout(600)).toEqual([]);
    expect(g.up(300, 400, 700)).toEqual([{ type: 'wordNavEnd', steps: 2, via: 'scrub' }]);
    g.down(380, 400, 0, RSVP_PAUSED_RIGHT);
    expect(g.move(380, 460, 100)).toEqual([{ type: 'speedStart' }, { type: 'speedStep', steps: -2 }]);
    expect(g.up(380, 460, 200)).toEqual([{ type: 'speedEnd', steps: -2 }]);
  });

  it('Reader: no drag gestures at all', () => {
    const g = new TouchGesture(CFG);
    g.down(100, 300, 0, READER);
    expect(g.move(200, 300, 30)).toEqual([]);
    expect(g.up(200, 300, 60)).toEqual([]);
    g.down(100, 300, 0, READER);
    expect(g.move(100, 200, 30)).toEqual([]);
    expect(g.up(100, 200, 60)).toEqual([]);
  });

  it('a scrub or speed drag cut off by the browser still ends', () => {
    const g = new TouchGesture(CFG);
    g.down(300, 400, 0, RSVP_PAUSED);
    g.move(200, 400, 30);
    expect(g.cancel()).toEqual([{ type: 'wordNavEnd', steps: 2, via: 'scrub' }]);
    g.down(300, 400, 0, RSVP_PLAYING);
    g.timeout(200);
    g.move(300, 330, 300);
    expect(g.cancel()).toEqual([{ type: 'speedEnd', steps: 2 }, { type: 'holdEnd' }]);
  });
});

describe('gesture maths', () => {
  it('ratchet: whole notches only, signed, truncated toward zero', () => {
    expect(ratchetSteps(29, 30)).toBe(0);
    expect(ratchetSteps(30, 30)).toBe(1);
    expect(ratchetSteps(95, 30)).toBe(3);
    expect(ratchetSteps(-59, 30)).toBe(-1);
    expect(ratchetSteps(-60, 30)).toBe(-2);
    expect(ratchetSteps(-0.5, 30)).toBe(0);
    expect(Object.is(ratchetSteps(-5, 30), -0)).toBe(false);
    expect(ratchetSteps(100, 0)).toBe(0);
  });

  it('side hold repeats accelerate gently to a floor', () => {
    const seq = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(repeatIntervalMs);
    expect(seq[0]).toBe(280);
    for (let i = 1; i < seq.length; i++) expect(seq[i]).toBeLessThanOrEqual(seq[i - 1]);
    expect(repeatIntervalMs(50)).toBe(REPEAT_MIN_MS);
    expect(REPEAT_MIN_MS).toBeGreaterThanOrEqual(80);
  });

  it('sideOf splits a box into thirds', () => {
    expect(sideOf(10, 0, 412)).toBe(-1);
    expect(sideOf(206, 0, 412)).toBe(0);
    expect(sideOf(400, 0, 412)).toBe(1);
    expect(sideOf(150, 100, 300)).toBe(-1);
    expect(sideOf(200, 0, 0)).toBe(0);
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

  it('Guided, paused: a sideways drag scrubs words; it no longer changes speed', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const p = paragraph();
    const start = engine.currentIndex.value;
    touch(p, 'pointerdown', 300, 400);
    touch(p, 'pointermove', 250, 402);
    touch(p, 'pointermove', 180, 404);
    touch(p, 'pointerup', 180, 404);
    expect(engine.currentIndex.value).toBe(start + 3);
    expect(engine.settings.value.wpm).toBe(300);
    touch(p, 'pointerdown', 180, 400);
    touch(p, 'pointermove', 265, 400);
    touch(p, 'pointerup', 265, 400);
    expect(engine.currentIndex.value).toBe(start + 1);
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
