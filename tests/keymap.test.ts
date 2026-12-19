import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { ACTIONS, actionDef, UNBOUND_BY_DEFAULT, type ActionId, type KeyScope } from '../src/shared/actions';
import {
  EMPTY_MATCH_STATE,
  eventToChord,
  findConflicts,
  formatKey,
  keysFor,
  migrateLegacyKeys,
  normalizeBinding,
  resolve,
  sanitizeKeymap,
  type Keymap,
} from '../src/shared/keymap';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { IReaderEngine, ReaderMode } from '../src/shared/types';
import { createKeyDispatcher, type ActionHandler } from '../src/ui/keys/useKeyDispatcher';

const MODES: readonly ReaderMode[] = ['rsvp', 'guided', 'split', 'prose'];

function key(k: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
}

function act(
  e: KeyboardEvent,
  mode: ReaderMode,
  keymap: Keymap = {},
  scope: KeyScope = 'reader',
): ActionId | null {
  return resolve(e, { mode, scope }, keymap, EMPTY_MATCH_STATE, 0, false).action;
}

describe('key grammar', () => {
  it('names chords the same way from events and from stored bindings', () => {
    expect(eventToChord(key(' '), false)).toBe('Space');
    expect(eventToChord(key('G', { shiftKey: true }), false)).toBe('Shift+g');
    expect(eventToChord(key('G'), false)).toBe('g'); // Caps Lock
    expect(eventToChord(key('?', { shiftKey: true }), false)).toBe('?');
    expect(eventToChord(key('ArrowUp', { shiftKey: true }), false)).toBe('Shift+ArrowUp');
    expect(eventToChord(key('f', { ctrlKey: true }), false)).toBe('Mod+f');
    expect(eventToChord(key('f', { metaKey: true }), true)).toBe('Mod+f');
    expect(eventToChord(key('d', { ctrlKey: true }), true)).toBe('Ctrl+d');
    expect(eventToChord(key('Shift', { shiftKey: true }), false)).toBe('');

    expect(normalizeBinding('G', false)).toBe('Shift+g');
    expect(normalizeBinding(' ', false)).toBe('Space');
    expect(normalizeBinding('Ctrl+d', false)).toBe('Mod+d');
    expect(normalizeBinding('Ctrl+d', true)).toBe('Ctrl+d');
    expect(normalizeBinding('Shift+Mod+G', false)).toBe('Mod+Shift+g');
    expect(normalizeBinding('g  g', false)).toBe('g g');
    expect(normalizeBinding('Mod++', false)).toBe('Mod++');
  });

  it('formats keys for display', () => {
    expect(formatKey('Mod+k', false)).toBe('Ctrl+K');
    expect(formatKey('Mod+k', true)).toBe('⌘K');
    expect(formatKey('Shift+g', false)).toBe('G');
    expect(formatKey('g g', false)).toBe('g g');
    expect(formatKey('ArrowUp', false)).toBe('↑');
    expect(formatKey('Shift+ArrowDown', false)).toBe('Shift+↓');
    expect(formatKey('Space', false)).toBe('Space');
  });
});

describe('default keys match v2 in every mode', () => {
  // What each key did in 2.5.0 (ReaderApp + ProseStage handlers), per mode
  const SAME_IN_ALL: Array<[string, KeyboardEventInit, ActionId]> = [
    [' ', {}, 'playback.toggle'],
    ['.', {}, 'playback.toggleInPlace'],
    ['s', {}, 'speed.slower'],
    [',', {}, 'speed.slower'],
    ['d', {}, 'speed.faster'],
    ['/', {}, 'speed.faster'],
    ['w', {}, 'speed.toggleRamp'],
    ['ArrowLeft', {}, 'nav.wordBack'],
    ['ArrowRight', {}, 'nav.wordForward'],
    ['r', {}, 'nav.rewindSentence'],
    ['Backspace', {}, 'nav.goBack'],
    ['j', {}, 'scroll.glideDown'],
    ['k', {}, 'scroll.glideUp'],
    ['d', { ctrlKey: true }, 'scroll.halfPageDown'],
    ['u', { ctrlKey: true }, 'scroll.halfPageUp'],
    ['G', { shiftKey: true }, 'scroll.bottom'],
    ['m', {}, 'mode.cycle'],
    ['1', {}, 'mode.rsvp'],
    ['2', {}, 'mode.guided'],
    ['3', {}, 'mode.split'],
    ['4', {}, 'mode.reader'],
    ['-', {}, 'text.smaller'],
    ['[', {}, 'text.smaller'],
    ['=', {}, 'text.larger'],
    [']', {}, 'text.larger'],
    ['c', {}, 'toggle.citations'],
    ['a', {}, 'toggle.asides'],
    ['v', {}, 'toggle.tts'],
    ['b', {}, 'bookmark.sentence'],
    ['k', { ctrlKey: true }, 'palette.open'],
    ['Escape', {}, 'ui.close'],
    // v2 ignored Shift and letter case for its own bindings
    ['S', { shiftKey: true }, 'speed.slower'],
    [' ', { shiftKey: true }, 'playback.toggle'],
    ['ArrowLeft', { shiftKey: true }, 'nav.wordBack'],
  ];

  for (const mode of MODES) {
    it(mode, () => {
      for (const [k, init, expected] of SAME_IN_ALL) {
        expect(act(key(k, init), mode), `${JSON.stringify(init)} ${k}`).toBe(expected);
      }
      const reader = mode === 'prose';
      expect(act(key('ArrowUp'), mode)).toBe(reader ? 'reader.lineUp' : 'nav.paragraphBack');
      expect(act(key('ArrowDown'), mode)).toBe(reader ? 'reader.lineDown' : 'nav.paragraphForward');
      expect(act(key('ArrowUp', { shiftKey: true }), mode)).toBe(reader ? 'reader.paragraphBack' : 'nav.paragraphBack');
      expect(act(key('ArrowDown', { shiftKey: true }), mode)).toBe(
        reader ? 'reader.paragraphForward' : 'nav.paragraphForward',
      );
      expect(act(key("'"), mode)).toBe(reader ? 'reader.jumpToLine' : null);
      // Modifier combinations v2 left to the browser stay unclaimed
      expect(act(key('s', { altKey: true }), mode)).toBeNull();
      expect(act(key('ArrowUp', { ctrlKey: true }), mode)).toBeNull();
      expect(act(key('x'), mode)).toBeNull();
    });
  }

  it('gives the new actions their agreed keys', () => {
    expect(act(key('f', { ctrlKey: true }), 'rsvp')).toBe('search.open');
    expect(act(key('F3'), 'guided')).toBe('search.next');
    expect(act(key('g', { ctrlKey: true }), 'guided')).toBe('search.next');
    expect(act(key('F3', { shiftKey: true }), 'guided')).toBe('search.prev');
    expect(act(key('?', { shiftKey: true }), 'prose')).toBe('help.keys');
    expect(act(key(',', { ctrlKey: true }), 'prose')).toBe('settings.open');
    expect(act(key('i'), 'prose')).toBe('hover.show');
  });
});

describe('sequences, scopes, overrides', () => {
  it('tells "g g" from Shift+g, with a 600 ms window', () => {
    const ctx = { mode: 'guided' as ReaderMode, scope: 'reader' as KeyScope };
    const first = resolve(key('g'), ctx, {}, EMPTY_MATCH_STATE, 1000, false);
    expect(first).toMatchObject({ action: null, pending: true });
    expect(resolve(key('g'), ctx, {}, first.state, 1500, false).action).toBe('scroll.top');
    // Too slow: the second g starts a new sequence
    expect(resolve(key('g'), ctx, {}, first.state, 1700, false)).toMatchObject({ action: null, pending: true });
    // Another key in between cancels it
    const other = resolve(key('s'), ctx, {}, first.state, 1100, false);
    expect(other.action).toBe('speed.slower');
    expect(resolve(key('g'), ctx, {}, other.state, 1200, false).pending).toBe(true);
    expect(act(key('G', { shiftKey: true }), 'guided')).toBe('scroll.bottom');
  });

  it('lets a chosen key win over a default one, and unbinds with an empty list', () => {
    // v2: rebinding Bookmark to "j" took the key away from scrolling
    expect(act(key('j'), 'guided', { 'bookmark.sentence': ['j'] })).toBe('bookmark.sentence');
    expect(act(key('b'), 'guided', { 'bookmark.sentence': ['j'] })).toBeNull();
    expect(act(key('c'), 'guided', { 'toggle.citations': [] })).toBeNull();
    expect(keysFor('speed.slower', { 'speed.slower': ['a', 'z'] })).toEqual(['a', 'z']);
    // Fixed actions ignore overrides
    expect(keysFor('ui.close', { 'ui.close': ['q'] } as Keymap)).toEqual(['Escape']);
  });

  it('gives a card or the search bar its keys first, and the reader keys behind them', () => {
    expect(act(key('ArrowLeft'), 'rsvp', {}, 'card')).toBe('card.prev');
    expect(act(key('ArrowDown'), 'prose', {}, 'card')).toBe('card.next');
    expect(act(key(' '), 'rsvp', {}, 'card')).toBe('card.confirm');
    expect(act(key('Enter'), 'rsvp', {}, 'card')).toBe('card.confirm');
    expect(act(key('s'), 'rsvp', {}, 'card')).toBe('speed.slower');
    expect(act(key('Enter'), 'guided', {}, 'search')).toBe('search.stepNext');
    expect(act(key('Enter', { shiftKey: true }), 'guided', {}, 'search')).toBe('search.stepPrev');
    expect(act(key('Enter'), 'guided')).toBeNull();
  });

  it('migrates the 13 v2 key settings', () => {
    const v2Defaults = {
      keyPause: ' ', keySlower: 's', keyFaster: 'd', keyWordBack: 'ArrowLeft', keyWordForward: 'ArrowRight',
      keyParagraphBack: 'ArrowUp', keyParagraphForward: 'ArrowDown', keyRewindSentence: 'r', keyToggleMode: 'm',
      keyBookmark: 'b', keyToggleTts: 'v', keyToggleTargetRamp: 'w', keyToggleCitations: 'c',
    };
    expect(migrateLegacyKeys(v2Defaults)).toEqual({});
    const map = migrateLegacyKeys({ ...v2Defaults, keyPause: 'p', keyFaster: 'F', keyParagraphForward: 'n', keyToggleMode: 'Tab' });
    expect(map).toEqual({
      'playback.toggle': ['p'],
      'speed.faster': ['f', '/'],
      'nav.paragraphForward': ['n'],
      'reader.paragraphForward': ['n', 'Shift+ArrowDown'],
      'mode.cycle': ['Tab'],
    });
    // The rebound keys behave as in v2
    expect(act(key('p'), 'rsvp', map)).toBe('playback.toggle');
    expect(act(key(' '), 'rsvp', map)).toBeNull();
    expect(act(key('/'), 'rsvp', map)).toBe('speed.faster');
    expect(act(key('d'), 'rsvp', map)).toBeNull();
    expect(act(key('n'), 'guided', map)).toBe('nav.paragraphForward');
    expect(act(key('n'), 'prose', map)).toBe('reader.paragraphForward');
    expect(act(key('ArrowDown'), 'guided', map)).toBeNull();
    expect(act(key('ArrowDown'), 'prose', map)).toBe('reader.lineDown');
  });

  it('sanitizes stored keymaps', () => {
    expect(
      sanitizeKeymap({ 'speed.slower': ['A', 'a', 'x', 'y', 'z', 'q'], nope: ['x'], 'ui.close': ['q'], 'mode.cycle': 'm' }, false),
    ).toEqual({ 'speed.slower': ['Shift+a', 'a', 'x', 'y'] });
    expect(sanitizeKeymap(null)).toEqual({});
  });
});

describe('conflicts', () => {
  it('finds none among the defaults', () => {
    expect(findConflicts({}, false)).toEqual([]);
    expect(findConflicts({}, true)).toEqual([]);
  });

  it('flags a shared key only within the same mode and scope', () => {
    // ↑ is "Line up" in Reader and "Previous paragraph" elsewhere: fine
    expect(findConflicts({ 'reader.lineUp': ['ArrowUp'], 'nav.paragraphBack': ['ArrowUp'] }, false)).toEqual([]);
    // Space in a card and in the reader: different scopes
    expect(findConflicts({ 'card.confirm': ['Space'] }, false)).toEqual([]);

    const both = findConflicts({ 'bookmark.sentence': ['s'] }, false);
    expect(both).toEqual([
      { key: 's', scope: 'reader', modes: [...MODES], actions: ['speed.slower', 'bookmark.sentence'] },
    ]);

    // A Reader-only action against an all-modes one collides in Reader only
    const readerOnly = findConflicts({ 'reader.jumpToLine': ['b'] }, false);
    expect(readerOnly).toEqual([
      { key: 'b', scope: 'reader', modes: ['prose'], actions: ['reader.jumpToLine', 'bookmark.sentence'] },
    ]);

    // A single key that is also the start of a sequence
    expect(findConflicts({ 'bookmark.sentence': ['g'] }, false)).toEqual([
      { key: 'g', scope: 'reader', modes: [...MODES], actions: ['scroll.top', 'bookmark.sentence'] },
    ]);

    // Ctrl and Mod are the same key off macOS, different ones on it
    expect(findConflicts({ 'bookmark.sentence': ['Mod+d'] }, false)).toHaveLength(1);
    expect(findConflicts({ 'bookmark.sentence': ['Mod+d'] }, true)).toEqual([]);
  });
});

describe('key dispatcher', () => {
  function setup(mode: ReaderMode = 'guided', keymap: Keymap = {}) {
    const calls: string[] = [];
    const state = { scope: 'reader' as KeyScope, modal: false };
    const engine = {
      mode: signal<ReaderMode>(mode),
      settings: signal({ ...DEFAULT_SETTINGS }),
      signalFlash: vi.fn(),
    } as unknown as IReaderEngine;
    const handlers: Partial<Record<ActionId, ActionHandler>> = {};
    for (const a of ACTIONS) {
      handlers[a.id] =
        a.kind === 'hold'
          ? () => {
              calls.push(`${a.id}:start`);
              return () => calls.push(`${a.id}:stop`);
            }
          : () => {
              calls.push(a.id);
            };
    }
    const dispatcher = createKeyDispatcher(() => ({
      engine,
      getScope: () => state.scope,
      isModalOpen: () => state.modal,
      handlers,
      getKeymap: () => keymap,
    }));
    const press = (k: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
      const e = key(k, init);
      target.addEventListener('keydown', dispatcher.onKeyDown as EventListener, { once: true });
      target.dispatchEvent(e);
      return e;
    };
    const up = (k: string, init: KeyboardEventInit = {}) =>
      dispatcher.onKeyUp(new KeyboardEvent('keyup', { key: k, ...init }));
    return { calls, state, engine, handlers, dispatcher, press, up };
  }

  it('runs the action, claims the key, and flashes for mode and speed keys', () => {
    const t = setup();
    const e = t.press('2');
    expect(t.calls).toEqual(['mode.guided']);
    expect(e.defaultPrevented).toBe(true);
    expect(t.engine.signalFlash).toHaveBeenCalledWith('mode', 'key');
    t.press(',');
    expect(t.engine.signalFlash).toHaveBeenLastCalledWith('wpm', 'key');
    t.press(' ');
    expect(t.engine.signalFlash).toHaveBeenCalledTimes(2);
  });

  it('leaves a key alone when the handler had nothing to do', () => {
    const t = setup();
    t.handlers['nav.goBack'] = () => false;
    const e = t.press('Backspace');
    expect(e.defaultPrevented).toBe(false);
    const unbound = t.press('x');
    expect(unbound.defaultPrevented).toBe(false);
  });

  it('claims Ctrl/⌘+F before the browser, also while typing', () => {
    const t = setup('rsvp');
    const input = document.createElement('input');
    document.body.appendChild(input);
    const isMac = /mac/i.test(navigator.platform);
    const e = t.press('f', isMac ? { metaKey: true } : { ctrlKey: true }, input);
    expect(t.calls).toEqual(['search.open']);
    expect(e.defaultPrevented).toBe(true);
    // Plain keys typed into a field are not shortcuts
    const typed = t.press('s', {}, input);
    expect(typed.defaultPrevented).toBe(false);
    expect(t.calls).toEqual(['search.open']);
    // Escape still closes things from inside a field
    t.press('Escape', {}, input);
    expect(t.calls).toEqual(['search.open', 'ui.close']);
    input.remove();
  });

  it('lets only Escape and the palette key through while a palette or menu is open', () => {
    const t = setup();
    t.state.modal = true;
    expect(t.press(' ').defaultPrevented).toBe(false);
    expect(t.press('ArrowDown').defaultPrevented).toBe(false);
    expect(t.press('g').defaultPrevented).toBe(false);
    t.press('Escape');
    expect(t.calls).toEqual(['ui.close']);
  });

  it('holds j / k until key up or blur, without restarting on auto-repeat', () => {
    const t = setup();
    t.press('j', { code: 'KeyJ' });
    t.press('j', { code: 'KeyJ', repeat: true });
    expect(t.calls).toEqual(['scroll.glideDown:start']);
    // Switching direction ends the first hold; releasing the first key later changes nothing
    t.press('k', { code: 'KeyK' });
    t.up('j', { code: 'KeyJ' });
    expect(t.calls).toEqual(['scroll.glideDown:start', 'scroll.glideDown:stop', 'scroll.glideUp:start']);
    t.up('K', { code: 'KeyK', shiftKey: true });
    expect(t.calls.at(-1)).toBe('scroll.glideUp:stop');
    t.press('j', { code: 'KeyJ' });
    t.dispatcher.release();
    expect(t.calls.at(-1)).toBe('scroll.glideDown:stop');
    t.dispatcher.release();
    expect(t.calls.filter((c) => c.endsWith(':stop'))).toHaveLength(3);
  });

  it('swallows the first g, runs "g g", and ignores auto-repeat for one-shot actions', () => {
    const t = setup();
    expect(t.press('g').defaultPrevented).toBe(true);
    expect(t.calls).toEqual([]);
    t.press('g');
    expect(t.calls).toEqual(['scroll.top']);
    t.press(' ', { repeat: true });
    expect(t.calls).toEqual(['scroll.top']);
    t.press('ArrowRight', { repeat: true });
    expect(t.calls).toEqual(['scroll.top', 'nav.wordForward']);
  });

  it('follows the keymap and the scope', () => {
    const t = setup('prose', { 'bookmark.sentence': ['j'] });
    t.press('j');
    expect(t.calls).toEqual(['bookmark.sentence']);
    t.state.scope = 'card';
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.calls).toEqual(['bookmark.sentence', 'card.next', 'card.confirm']);
  });

  it('has a default key or is reachable for every action', () => {
    for (const a of ACTIONS) {
      expect(actionDef(a.id).label.length).toBeGreaterThan(0);
      if (UNBOUND_BY_DEFAULT.has(a.id)) continue;
      expect(a.defaultKeys.length, a.id).toBeGreaterThan(0);
    }
  });
});
