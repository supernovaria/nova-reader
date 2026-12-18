import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { storageClient } from '../src/storage/storage-client';
import { updateSettings } from '../src/storage/settings-store';
import { CommandPalette, keyboardViewport } from '../src/ui/CommandPalette';
import { ControlBar } from '../src/ui/ControlBar';
import { OutlineRail, phoneRailVisibility } from '../src/ui/OutlineRail';
import { phoneLayoutFor } from '../src/ui/phone/phone-layout';
import {
  closePhoneOverlays,
  phoneModeMenuOpen,
  phoneSheetOpen,
  sheetOffset,
  sheetOpenAfterDrag,
} from '../src/ui/phone/sheet';
import { formatShortDuration, TopHud } from '../src/ui/TopHud';
import { leaveForOriginal } from '../src/web/app/show-on-page';

describe('phone layout detection', () => {
  it('gives touch-only phone viewports the phone chrome, by orientation', () => {
    expect(phoneLayoutFor({ width: 412, height: 915, touchOnly: true })).toBe('portrait');
    expect(phoneLayoutFor({ width: 915, height: 412, touchOnly: true })).toBe('landscape');
    expect(phoneLayoutFor({ width: 932, height: 430, touchOnly: true })).toBe('landscape');
    expect(phoneLayoutFor({ width: 360, height: 640, touchOnly: true })).toBe('portrait');
  });

  it('keeps desktop windows, narrow side panels and tablets as they are', () => {
    expect(phoneLayoutFor({ width: 1280, height: 800, touchOnly: false })).toBeNull();
    expect(phoneLayoutFor({ width: 400, height: 900, touchOnly: false })).toBeNull();
    expect(phoneLayoutFor({ width: 900, height: 400, touchOnly: false })).toBeNull();
    expect(phoneLayoutFor({ width: 820, height: 1180, touchOnly: true })).toBeNull();
    expect(phoneLayoutFor({ width: 1180, height: 820, touchOnly: true })).toBeNull();
    expect(phoneLayoutFor({ width: 0, height: 0, touchOnly: true })).toBeNull();
  });
});

describe('outline rail on phones', () => {
  it('shows while the chrome is awake, fades with it while calm, and leaves RSVP while playing', () => {
    const v = (mode: 'rsvp' | 'guided' | 'split' | 'prose', playing: boolean, calm: boolean, expanded = false) =>
      phoneRailVisibility({ mode, playing, calm, expanded });
    for (const mode of ['rsvp', 'guided', 'split', 'prose'] as const) {
      // Awake (paused or tapped): shown in every mode
      expect(v(mode, false, false)).toBe('shown');
      expect(v(mode, true, false)).toBe('shown');
      // Calm and paused: faint, still there to tap
      expect(v(mode, false, true)).toBe('faded');
      // An open outline card always shows
      expect(v(mode, true, true, true)).toBe('shown');
    }
    // Calm while playing: faint beside the text, gone beside the one RSVP word
    expect(v('guided', true, true)).toBe('faded');
    expect(v('split', true, true)).toBe('faded');
    expect(v('prose', true, true)).toBe('faded');
    expect(v('rsvp', true, true)).toBe('hidden');
  });

  it('keyboardViewport: the part above an on-screen keyboard, or null when nothing covers the window', () => {
    expect(keyboardViewport({ innerHeight: 915 })).toBeNull();
    expect(keyboardViewport({ innerHeight: 915, visualViewport: { height: 915, offsetTop: 0 } })).toBeNull();
    expect(keyboardViewport({ innerHeight: 915, visualViewport: { height: 860, offsetTop: 0 } })).toBeNull();
    expect(keyboardViewport({ innerHeight: 915, visualViewport: { height: 560.4, offsetTop: 12.2 } })).toEqual({ top: 12, height: 560 });
  });
});

describe('pull-up sheet drag', () => {
  const H = 380;
  it('follows the finger between closed and open', () => {
    expect(sheetOffset(false, 0, H)).toBe(H);
    expect(sheetOffset(false, -100, H)).toBe(H - 100);
    expect(sheetOffset(false, -900, H)).toBe(0);
    expect(sheetOffset(false, 50, H)).toBe(H);
    expect(sheetOffset(true, 60, H)).toBe(60);
    expect(sheetOffset(true, -60, H)).toBe(0);
  });

  it('opens on a long enough pull or an upward flick, and closes the same way down', () => {
    expect(sheetOpenAfterDrag(false, -30, 0, H)).toBe(false);
    expect(sheetOpenAfterDrag(false, -95, 0, H)).toBe(true);
    expect(sheetOpenAfterDrag(false, -20, -0.8, H)).toBe(true);
    expect(sheetOpenAfterDrag(false, -150, 0.8, H)).toBe(false);
    expect(sheetOpenAfterDrag(true, 30, 0, H)).toBe(true);
    expect(sheetOpenAfterDrag(true, 120, 0, H)).toBe(false);
    expect(sheetOpenAfterDrag(true, 20, 0.8, H)).toBe(false);
    expect(sheetOpenAfterDrag(true, 150, -0.8, H)).toBe(true);
  });
});

describe('phone top band', () => {
  it('shows compact times', () => {
    expect(formatShortDuration(0)).toBe('0m');
    expect(formatShortDuration(45_000)).toBe('45s');
    expect(formatShortDuration(7 * 60_000 + 10_000)).toBe('7m');
    expect(formatShortDuration(65 * 60_000)).toBe('1h 5m');
    expect(formatShortDuration(120 * 60_000)).toBe('2h');
  });
});

describe('show on page (web)', () => {
  it('saves the session before navigating this tab', async () => {
    const order: string[] = [];
    const nav = vi.fn((url: string) => order.push(`nav ${url}`));
    await leaveForOriginal(
      'https://a.example/p#:~:text=x',
      () => new Promise<void>((r) => setTimeout(() => (order.push('saved'), r()), 5)),
      nav,
    );
    expect(order).toEqual(['saved', 'nav https://a.example/p#:~:text=x']);
  });

  it('leaves anyway when the save hangs or fails', async () => {
    const nav = vi.fn();
    await leaveForOriginal('https://a.example/', () => new Promise<void>(() => undefined), nav, 10);
    expect(nav).toHaveBeenCalledWith('https://a.example/');
    const nav2 = vi.fn();
    await leaveForOriginal('https://b.example/', () => Promise.reject(new Error('x')), nav2, 10);
    expect(nav2).toHaveBeenCalledWith('https://b.example/');
  });
});

/** jsdom has no PointerEvent (and no onpointer* props, so Preact listens for 'PointerDown') */
function pointer(el: Element, type: string, id: number, x: number, y: number): void {
  const name = `on${type}` in el ? type : type.replace(/^pointer(\w)/, (_, c: string) => `Pointer${c.toUpperCase()}`);
  const e = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: id });
  Object.defineProperty(e, 'pointerType', { value: 'touch' });
  el.dispatchEvent(e);
}

describe('phone chrome', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;

  beforeAll(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      });
    }
  });

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, defaultMode: 'rsvp', wpm: 300 });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    const md = '# A title\n\n## First part\n\nOne two three. Four five six.\n\nSeven eight nine. Ten eleven twelve.';
    await engine.loadDocument(assembleDocument(ingestMarkdown(md, { title: 'A title', sourceType: 'paste' })), 0);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    closePhoneOverlays();
    engine.dispose();
  });

  it('desktop keeps the full bar; a phone gets the mode chip, play and speed', async () => {
    await act(() => render(<ControlBar engine={engine} />, container));
    expect(container.querySelectorAll('.nova-mode-btn')).toHaveLength(4);
    expect(container.querySelector('.nova-phone-row')).toBeNull();

    await act(() => render(<ControlBar engine={engine} layout="portrait" />, container));
    expect(container.querySelector('.nova-mode-btn')).toBeNull();
    const row = container.querySelector('.nova-phone-row')!;
    expect(row.querySelector('.nova-phone-chip')!.textContent).toContain('RSVP');
    expect(row.querySelector('.nova-phone-play')).not.toBeNull();
    expect(row.querySelector('.nova-phone-wpm-n')!.textContent).toContain('300');
    // Portrait leaves the word / sentence buttons to the sheet; landscape has room for them
    expect(row.querySelector('[aria-label="Back one sentence"]')).toBeNull();
    await act(() => render(<ControlBar engine={engine} layout="landscape" />, container));
    expect(container.querySelector('.nova-phone-row [aria-label="Back one sentence"]')).not.toBeNull();
  });

  it('the mode chip opens a four-mode menu that switches modes', async () => {
    await act(() => render(<ControlBar engine={engine} layout="portrait" />, container));
    await act(() => (container.querySelector('.nova-phone-chip') as HTMLButtonElement).click());
    expect(phoneModeMenuOpen.value).toBe(true);
    const items = [...container.querySelectorAll('.nova-phone-menu-item')];
    expect(items.map((b) => b.querySelector('span')!.textContent)).toEqual(['RSVP', 'Guided', 'Split', 'Reader']);
    await act(() => (items[3] as HTMLButtonElement).click());
    expect(engine.mode.value).toBe('prose');
    expect(phoneModeMenuOpen.value).toBe(false);
    expect(container.querySelector('.nova-phone-chip')!.textContent).toContain('Reader');
  });

  it('the grip opens the sheet; the scrim closes it; its buttons drive the engine', async () => {
    await act(() => render(<ControlBar engine={engine} layout="portrait" />, container));
    const sheet = container.querySelector('.nova-phone-sheet')!;
    expect(sheet.classList.contains('is-open')).toBe(false);
    await act(() => (container.querySelector('.nova-phone-bar > .nova-phone-grip') as HTMLButtonElement).click());
    expect(phoneSheetOpen.value).toBe(true);
    expect(sheet.classList.contains('is-open')).toBe(true);

    const rewind = vi.spyOn(engine, 'rewindSentence');
    await act(() => (sheet.querySelector('[aria-label="Back one sentence"]') as HTMLButtonElement).click());
    expect(rewind).toHaveBeenCalledTimes(1);
    await act(() => ([...sheet.querySelectorAll('.nova-phone-seg-btn')][1] as HTMLButtonElement).click());
    expect(engine.mode.value).toBe('guided');

    await act(() => (container.querySelector('.nova-phone-scrim') as HTMLElement).click());
    expect(phoneSheetOpen.value).toBe(false);
    expect(sheet.classList.contains('is-open')).toBe(false);
  });

  it('dragging the bar up opens the sheet and dragging it down closes it; a drag is not a tap', async () => {
    await act(() => render(<ControlBar engine={engine} layout="portrait" />, container));
    const bar = container.querySelector('.nova-phone-bar')!;
    const play = bar.querySelector('.nova-phone-play') as HTMLButtonElement;
    const toggle = vi.spyOn(engine, 'togglePause');
    await act(async () => {
      pointer(play, 'pointerdown', 1, 200, 860);
      pointer(play, 'pointermove', 1, 200, 840);
      pointer(play, 'pointermove', 1, 202, 700);
      await new Promise((r) => setTimeout(r, 120));
      pointer(play, 'pointerup', 1, 202, 700);
      play.click();
    });
    expect(phoneSheetOpen.value).toBe(true);
    expect(toggle).not.toHaveBeenCalled();

    const sheet = container.querySelector('.nova-phone-sheet')!;
    await act(async () => {
      pointer(sheet, 'pointerdown', 2, 200, 560);
      pointer(sheet, 'pointermove', 2, 200, 600);
      pointer(sheet, 'pointermove', 2, 200, 760);
      await new Promise((r) => setTimeout(r, 120));
      pointer(sheet, 'pointerup', 2, 200, 760);
    });
    expect(phoneSheetOpen.value).toBe(false);

    // A short sideways move is no drag, and a plain tap still plays
    await act(async () => {
      pointer(play, 'pointerdown', 3, 200, 860);
      pointer(play, 'pointermove', 3, 240, 858);
      pointer(play, 'pointerup', 3, 240, 858);
      play.click();
    });
    expect(phoneSheetOpen.value).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('"Search commands" in the sheet closes the sheet and opens the command palette', async () => {
    const onOpenCommandPalette = vi.fn();
    await act(() => render(<ControlBar engine={engine} layout="portrait" onOpenCommandPalette={onOpenCommandPalette} />, container));
    await act(() => (container.querySelector('.nova-phone-bar > .nova-phone-grip') as HTMLButtonElement).click());
    expect(phoneSheetOpen.value).toBe(true);
    const tile = [...container.querySelectorAll<HTMLButtonElement>('.nova-phone-sheet .nova-phone-tile')].find(
      (b) => b.textContent === 'Search commands',
    )!;
    expect(tile).toBeTruthy();
    expect(tile.classList.contains('is-wide')).toBe(true);
    await act(() => tile.click());
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
    expect(phoneSheetOpen.value).toBe(false);
  });

  it('the command palette has a close button (no Esc key on a phone) and a tapped command runs', async () => {
    const onClose = vi.fn();
    // jsdom has no scrollIntoView
    Element.prototype.scrollIntoView ??= function () {};
    await act(() => render(<CommandPalette engine={engine} open onClose={onClose} />, container));
    const input = container.querySelector('.nova-palette-input') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('enterkeyhint')).toBe('go');
    await act(() => (container.querySelector('.nova-palette-close') as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalledTimes(1);

    const item = [...container.querySelectorAll<HTMLButtonElement>('.nova-palette-item')].find((b) =>
      b.textContent?.includes('Switch mode: Guided'),
    )!;
    await act(() => item.click());
    expect(engine.mode.value).toBe('guided');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('the outline rail carries its phone visibility; desktop leaves it to the calm CSS', async () => {
    const rail = () => container.querySelector('.nova-outline-rail')!;
    await act(() => render(<OutlineRail engine={engine} />, container));
    expect(rail().hasAttribute('data-rail')).toBe(false);
    await act(() => render(<OutlineRail engine={engine} layout="portrait" calm={false} />, container));
    expect(rail().getAttribute('data-rail')).toBe('shown');
    await act(() => render(<OutlineRail engine={engine} layout="portrait" calm />, container));
    expect(rail().getAttribute('data-rail')).toBe('faded');
    await act(() => {
      engine.playing.value = true;
    });
    expect(engine.mode.value).toBe('rsvp');
    expect(rail().getAttribute('data-rail')).toBe('hidden');
    await act(() => engine.setMode('prose'));
    expect(rail().getAttribute('data-rail')).toBe('faded');
    await act(() => {
      engine.playing.value = false;
    });
  });

  it('the phone top band is one line: close, section · title, time left', async () => {
    const onClose = vi.fn();
    await act(() => render(<TopHud engine={engine} onClose={onClose} layout="portrait" />, container));
    const row = container.querySelector('.nova-phone-hud-row')!;
    expect(row).not.toBeNull();
    expect(container.querySelector('.nova-hud-actions')).toBeNull();
    expect(container.querySelector('.nova-progress-track')).not.toBeNull();
    expect(row.querySelector('.nova-phone-hud-title')!.textContent).toContain('A title');
    expect(row.querySelector('.nova-phone-hud-left')!.textContent).toMatch(/left$/);
    await act(() => (row.querySelector('.nova-phone-hud-close') as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalled();
  });
});

describe('session save before leaving', () => {
  beforeEach(async () => {
    await resetDbConnectionForTest();
  });

  it('saveSessionNow writes the current place even when nothing is pending', async () => {
    const engine = new ReaderEngine();
    const md = '# T\n\n' + 'Word '.repeat(60);
    const doc = assembleDocument(ingestMarkdown(md, { title: 'T', sourceType: 'paste' }));
    await storageClient.saveDocument(doc);
    await engine.loadDocument(doc, 0);
    engine.seekToToken(25);
    await engine.saveSessionNow();
    const s = await storageClient.getSession(doc.id);
    expect(s?.tokenIndex).toBe(engine.displayIndex.value);
    expect(s?.tokenIndex).toBeGreaterThan(0);
    engine.dispose();
  });
});
