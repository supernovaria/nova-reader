import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clampPan,
  DOUBLE_TAP_ZOOM,
  doubleTapTransform,
  FITTED,
  MAX_ZOOM,
  pinchTransform,
  zoomAt,
} from '../src/ui/media-zoom';
import { MediaInspector } from '../src/ui/MediaInspector';
import { signal } from '@preact/signals';
import type { Block, IReaderEngine } from '../src/shared/types';

const SIZE = { width: 400, height: 300 };

describe('figure viewer zoom maths', () => {
  it('pinching apart zooms by the finger distance and keeps the midpoint on the same image point', () => {
    const next = pinchTransform(FITTED, { x: 50, y: 20 }, 100, { x: 50, y: 20 }, 200, SIZE);
    expect(next.zoom).toBe(2);
    // The image point under (50, 20) was (50, 20); at zoom 2 it is drawn at pan + 2p
    expect(next.pan.x + 2 * 50).toBeCloseTo(50);
    expect(next.pan.y + 2 * 20).toBeCloseTo(20);
  });

  it('moving both fingers pans, within the zoomed image', () => {
    const z2 = { zoom: 2, pan: { x: 0, y: 0 } };
    const next = pinchTransform(z2, { x: 0, y: 0 }, 100, { x: 30, y: -10 }, 100, SIZE);
    expect(next).toEqual({ zoom: 2, pan: { x: 30, y: -10 } });
    // Never past the edge: at zoom 2 a 400 px wide viewport can pan 200 px either way
    expect(clampPan({ x: 999, y: -999 }, 2, SIZE)).toEqual({ x: 200, y: -150 });
  });

  it('pinching in below 1x snaps back to the fitted view; zoom is capped', () => {
    expect(pinchTransform({ zoom: 1.5, pan: { x: 20, y: 0 } }, { x: 0, y: 0 }, 200, { x: 0, y: 0 }, 50, SIZE)).toEqual(FITTED);
    expect(zoomAt(FITTED, 50, { x: 0, y: 0 }, SIZE).zoom).toBe(MAX_ZOOM);
  });

  it('double tap zooms in around the tapped point, and back out when zoomed', () => {
    const inState = doubleTapTransform(FITTED, { x: 40, y: 0 }, SIZE);
    expect(inState.zoom).toBe(DOUBLE_TAP_ZOOM);
    expect(inState.pan.x + DOUBLE_TAP_ZOOM * 40).toBeCloseTo(40);
    expect(doubleTapTransform(inState, { x: 0, y: 0 }, SIZE)).toEqual(FITTED);
  });
});

describe('MediaInspector touch zoom', () => {
  let container: HTMLDivElement | null = null;
  afterEach(() => {
    if (container) render(null, container);
    container?.remove();
    container = null;
  });

  /** jsdom has no PointerEvent (and no onpointer* props, so Preact listens for 'PointerDown') */
  function pointer(el: Element, type: string, id: number, x: number, y: number): void {
    const name = `on${type}` in el ? type : type.replace(/^pointer(\w)/, (_, c: string) => `Pointer${c.toUpperCase()}`);
    const e = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(e, 'pointerId', { value: id });
    Object.defineProperty(e, 'pointerType', { value: 'touch' });
    el.dispatchEvent(e);
  }

  it('a double tap zooms the figure, and closing it resets the zoom', async () => {
    const figure = { type: 'figure', src: 'https://example.com/a.png', alt: 'A', captionText: 'Cap' } as unknown as Block;
    const active = signal<Block | null>(figure);
    const engine = { activeMediaBlock: active, dismissMediaCard: () => (active.value = null) } as unknown as IReaderEngine;
    container = document.createElement('div');
    document.body.appendChild(container);
    render(<MediaInspector engine={engine} />, container);
    // Effects run after paint (Preact falls back to a 100 ms timer in jsdom)
    await new Promise((r) => setTimeout(r, 120));
    const viewport = container.querySelector('.nova-media-img-viewport')!;
    const img = () => container!.querySelector<HTMLImageElement>('.nova-media-img-viewport img')!;
    expect(img().style.transform).toContain('scale(1)');

    pointer(viewport, 'pointerdown', 1, 10, 10);
    pointer(viewport, 'pointerup', 1, 10, 10);
    pointer(viewport, 'pointerdown', 2, 11, 10);
    pointer(viewport, 'pointerup', 2, 11, 10);
    await new Promise((r) => setTimeout(r, 0));
    expect(img().style.transform).toContain(`scale(${DOUBLE_TAP_ZOOM})`);

    // Two fingers spreading apart zoom further
    pointer(viewport, 'pointerdown', 3, 0, 0);
    pointer(viewport, 'pointerdown', 4, 100, 0);
    pointer(viewport, 'pointermove', 4, 200, 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(img().style.transform).toContain(`scale(${DOUBLE_TAP_ZOOM * 2})`);
    pointer(viewport, 'pointerup', 3, 0, 0);
    pointer(viewport, 'pointerup', 4, 200, 0);

    // Close, then open the same figure again: fitted
    active.value = null;
    await new Promise((r) => setTimeout(r, 0));
    active.value = figure;
    await new Promise((r) => setTimeout(r, 120));
    expect(img().style.transform).toContain('scale(1)');
  });
});
