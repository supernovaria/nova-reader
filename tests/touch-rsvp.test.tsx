import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { SETTING_DESCRIPTORS } from '../src/shared/setting-descriptors';
import { DEFAULT_SETTINGS, validateSettings } from '../src/shared/settings';
import type { InlineSpan, NovaDocument, RawBlock } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, readUiState, updateSettings, writeUiState } from '../src/storage/settings-store';
import {
  HINT_RETIRE_AFTER,
  hintActive,
  hintUses,
  loadHints,
  recordHintUse,
  resetHintsForTests,
} from '../src/ui/feedback/hints';
import { ReaderApp } from '../src/ui/ReaderApp';
import { focalFraction, isStackedStage, stackOpacity } from '../src/ui/rsvp/peek-stack';
import { pickTouchHint } from '../src/ui/rsvp/TouchOverlays';
import { strokeDeltaLabel } from '../src/ui/touch/touch-feedback';

describe('hints that retire themselves', () => {
  beforeEach(async () => {
    await resetDbConnectionForTest();
    await writeUiState({ hintUses: undefined, blinkHintSeen: undefined });
    resetHintsForTests(null);
  });

  it('shows until used twice, and stores the count per device', async () => {
    await loadHints();
    expect(hintUses('speedDrag')).toBe(0);
    expect(hintActive('speedDrag')).toBe(true);
    recordHintUse('speedDrag');
    expect(hintActive('speedDrag')).toBe(true);
    recordHintUse('speedDrag');
    expect(hintActive('speedDrag')).toBe(false);
    recordHintUse('speedDrag');
    expect(hintUses('speedDrag')).toBe(HINT_RETIRE_AFTER);
    expect(hintActive('wordNav')).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect((await readUiState()).hintUses).toEqual({ speedDrag: 2 });
    // A fresh session reads it back
    resetHintsForTests(null);
    expect(hintActive('speedDrag')).toBe(false); // not loaded yet: nothing shows
    await loadHints();
    expect(hintActive('speedDrag')).toBe(false);
    expect(hintActive('peek')).toBe(true);
  });

  it('a blink hint already seen once (v3.4.2) shows once more', async () => {
    await writeUiState({ blinkHintSeen: true });
    await loadHints();
    expect(hintUses('blink')).toBe(1);
    expect(hintActive('blink')).toBe(true);
  });

  it('picks the hint for the state: speed drag, then peek while playing; word steps when paused', () => {
    resetHintsForTests({});
    expect(pickTouchHint(true, true)).toBe('speedDrag');
    expect(pickTouchHint(true, false)).toBe('peek');
    expect(pickTouchHint(false, true)).toBe('wordNav');
    resetHintsForTests({ speedDrag: 2, wordNav: 2 });
    expect(pickTouchHint(true, true)).toBe('peek');
    expect(pickTouchHint(false, true)).toBeNull();
  });
});

describe('focal point and the peek stack', () => {
  it('focal point: new setting, 46 % by default, clamped to 35-55', () => {
    const d = SETTING_DESCRIPTORS.find((x) => x.key === 'rsvpFocalPoint');
    expect(d?.default).toBe(46);
    expect(DEFAULT_SETTINGS.rsvpFocalPoint).toBe(46);
    expect(validateSettings({ rsvpFocalPoint: 90 }).rsvpFocalPoint).not.toBe(90);
    expect(focalFraction(46)).toBeCloseTo(0.46);
    expect(focalFraction(10)).toBeCloseTo(0.35);
    expect(focalFraction(80)).toBeCloseTo(0.55);
    expect(focalFraction(Number.NaN)).toBeCloseTo(0.46);
  });

  it('touch speed control: drag by default', () => {
    expect(DEFAULT_SETTINGS.touchSpeedControl).toBe('drag');
    expect(validateSettings({ touchSpeedControl: 'buttons' }).touchSpeedControl).toBe('buttons');
    expect(validateSettings({ touchSpeedControl: 'wheel' }).touchSpeedControl).toBe('drag');
  });

  it('stacks on portrait or narrow stages only', () => {
    expect(isStackedStage(412, 760)).toBe(true);
    expect(isStackedStage(600, 400)).toBe(true);
    expect(isStackedStage(900, 1200)).toBe(true);
    expect(isStackedStage(915, 380)).toBe(false);
    expect(isStackedStage(0, 0)).toBe(false);
  });

  it('stacked words fade with distance', () => {
    const o = [1, 2, 3, 4, 5].map(stackOpacity);
    for (let i = 1; i < o.length; i++) expect(o[i]).toBeLessThan(o[i - 1]);
    expect(o[0]).toBeLessThan(0.5);
  });

  it('readout labels', () => {
    expect(strokeDeltaLabel(30)).toBe('+30');
    expect(strokeDeltaLabel(-20)).toBe('−20');
    expect(strokeDeltaLabel(0)).toBe('±0');
  });
});

// ---- RSVP in the reader (jsdom) ---------------------------------------------

const t = (text: string): InlineSpan => ({ text, flags: 0 });

function doc(): NovaDocument {
  const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const blocks: RawBlock[] = [
    { type: 'heading', level: 1, inlines: [t('Touch RSVP')] },
    { type: 'paragraph', inlines: [t(words + '.')] },
  ];
  return assembleDocument({ meta: { sourceType: 'webpage', title: 'Touch RSVP', url: 'https://example.org/r' }, blocks, footnotes: {} });
}

function touch(el: Element, type: string, x = 200, y = 400): void {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y });
  Object.defineProperties(e, { pointerType: { value: 'touch' }, pointerId: { value: 7 }, isPrimary: { value: true } });
  el.dispatchEvent(e);
}

function tap(el: Element, x: number, y = 400): void {
  touch(el, 'pointerdown', x, y);
  touch(el, 'pointerup', x, y);
}

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

describe('touch on the RSVP word', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;
  const restore: (() => void)[] = [];

  /** jsdom has no layout: give the stage a phone-sized box */
  const fakeBox = (width: number, height: number) => {
    const proto = HTMLElement.prototype;
    const cw = Object.getOwnPropertyDescriptor(proto, 'clientWidth');
    const ch = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    const rect = proto.getBoundingClientRect;
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => width });
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => height });
    proto.getBoundingClientRect = function () {
      return new DOMRect(0, 0, width, height);
    };
    restore.push(() => {
      if (cw) Object.defineProperty(proto, 'clientWidth', cw);
      if (ch) Object.defineProperty(proto, 'clientHeight', ch);
      proto.getBoundingClientRect = rect;
    });
  };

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
    resetHintsForTests({});
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', defaultMode: 'rsvp', wpm: 300, wpmStep: 10 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    await engine.loadDocument(doc(), 0);
    engine.setMode('rsvp');
  });

  afterEach(async () => {
    engine.pause();
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    restore.splice(0).forEach((f) => f());
    await resetDbConnectionForTest();
  });

  const stage = () => container.querySelector('.nova-rsvp-stage') as HTMLElement;

  it('a tap on the playing word pauses in place: the word stays on screen', async () => {
    fakeBox(412, 760);
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    engine.play();
    await flushUi();
    tap(stage(), 206);
    await flushUi();
    expect(engine.playing.value).toBe(false);
    expect(stage()).not.toBeNull();
    // Centre third plays again
    tap(stage(), 206);
    expect(engine.playing.value).toBe(true);
  });

  it('paused: tap the right / left third steps a word, the centre plays', async () => {
    fakeBox(412, 760);
    updateSettings({ showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const i0 = engine.currentIndex.value;
    tap(stage(), 380);
    expect(engine.currentIndex.value).toBe(i0 + 1);
    tap(stage(), 380);
    tap(stage(), 20);
    expect(engine.currentIndex.value).toBe(i0 + 1);
    expect(engine.playing.value).toBe(false);
    tap(stage(), 206);
    expect(engine.playing.value).toBe(true);
  });

  it('paused: scrubbing 120 px to the left moves three words forward', async () => {
    fakeBox(412, 760);
    updateSettings({ showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const i0 = engine.currentIndex.value;
    touch(stage(), 'pointerdown', 300, 400);
    touch(stage(), 'pointermove', 250, 400);
    touch(stage(), 'pointermove', 180, 401);
    touch(stage(), 'pointerup', 180, 401);
    expect(engine.currentIndex.value).toBe(i0 + 3);
  });

  it('a 3-notch drag up adds three speed steps and shows the readout above the word', async () => {
    fakeBox(412, 760);
    updateSettings({ showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    expect(stage().hasAttribute('data-nova-speed-drag')).toBe(true);
    touch(stage(), 'pointerdown', 206, 500);
    touch(stage(), 'pointermove', 206, 470);
    touch(stage(), 'pointermove', 206, 405);
    await flushUi();
    expect(engine.settings.value.wpm).toBe(330);
    const readout = container.querySelector('.nova-rsvp-readout')!;
    expect(readout.classList.contains('is-on')).toBe(true);
    expect(readout.textContent).toContain('330');
    expect(readout.textContent).toContain('+30 this stroke');
    // In the overhead region, not in the word grid
    expect(readout.closest('.nova-rsvp-overhead')).not.toBeNull();
    expect(readout.closest('.nova-word-grid')).toBeNull();
    touch(stage(), 'pointerup', 206, 405);
    expect(hintUses('speedDrag')).toBe(1);
  });

  it('with the buttons setting, no speed drag on the word', async () => {
    fakeBox(412, 760);
    updateSettings({ touchSpeedControl: 'buttons', showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    expect(stage().hasAttribute('data-nova-speed-drag')).toBe(false);
    touch(stage(), 'pointerdown', 206, 500);
    touch(stage(), 'pointermove', 206, 400);
    touch(stage(), 'pointerup', 206, 400);
    expect(engine.settings.value.wpm).toBe(300);
  });

  it('paused on a portrait stage: context stacked one word per line above and below', async () => {
    fakeBox(412, 760);
    updateSettings({ showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    for (let i = 0; i < 6; i++) engine.stepWord(1);
    await flushUi();
    expect(stage().classList.contains('is-stacked')).toBe(true);
    const above = [...container.querySelectorAll('.nova-rsvp-stack--above .nova-rsvp-stack-row')].map((r) => r.textContent);
    const below = [...container.querySelectorAll('.nova-rsvp-stack--below .nova-rsvp-stack-row')].map((r) => r.textContent);
    const current = engine.doc.value!.tokens[engine.currentIndex.value].display;
    const n = Number(current.replace(/\D/g, ''));
    expect(above).toEqual([n - 4, n - 3, n - 2, n - 1].map((k) => `word${k}`));
    expect(below).toEqual([1, 2, 3, 4, 5].map((k) => `word${n + k}`));
    expect(container.querySelector('.nova-rsvp-context')).toBeNull();
  });

  it('landscape keeps the context beside the word; the focal point is set on the stage', async () => {
    fakeBox(1280, 700);
    updateSettings({ showProseOnPause: false });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    for (let i = 0; i < 6; i++) engine.stepWord(1);
    await flushUi();
    expect(stage().classList.contains('is-stacked')).toBe(false);
    expect(container.querySelector('.nova-rsvp-stack')).toBeNull();
    expect(container.querySelector('.nova-rsvp-context--before')).not.toBeNull();
    expect(stage().style.getPropertyValue('--nova-rsvp-focal')).toBe('46.00%');
    expect(stage().style.getPropertyValue('--nova-rsvp-focal-l')).toBe('46.00fr');
    expect(stage().style.getPropertyValue('--nova-rsvp-focal-r')).toBe('54.00fr');
  });
});
