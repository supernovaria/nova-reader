/**
 * The reader's one keyboard entry point. A key event is resolved against the action
 * registry and the user's keymap (shared/keymap.ts), then handed to the handler
 * registered for that action. Components never listen for reader shortcuts themselves.
 */
import { useEffect, useRef } from 'preact/hooks';
import { actionDef, type ActionId, type KeyScope } from '../../shared/actions';
import { EMPTY_MATCH_STATE, resolve, type Keymap, type MatchState } from '../../shared/keymap';
import type { IReaderEngine } from '../../shared/types';
import { keymapSignal } from '../../storage/settings-store';

/**
 * Press actions: return false when there was nothing to do, so the key is left to the
 * page / browser. Hold actions: return the function that ends the hold (or false).
 * Touch gestures (ui/touch) run the same handlers without an event.
 */
export type ActionHandler = (e?: KeyboardEvent) => boolean | void | (() => void);

export interface KeyDispatcherOptions {
  engine: IReaderEngine;
  getScope: () => KeyScope;
  /** A palette / menu owns the keyboard: only `modalActions` get through */
  isModalOpen: () => boolean;
  handlers: Partial<Record<ActionId, ActionHandler>>;
  /** For tests; defaults to the stored keymap */
  getKeymap?: () => Keymap;
}

/** Actions that still work while a palette or menu is open */
const MODAL_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>(['ui.close', 'palette.open']);

export function isEditableTarget(e: KeyboardEvent): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const rawTarget = (path[0] ?? e.target) as Node | null;
  if (!rawTarget || !(rawTarget instanceof Element)) return false;

  const tag = rawTarget.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }
  if ((rawTarget as HTMLElement).isContentEditable) {
    return true;
  }
  return Boolean(rawTarget.closest('[contenteditable=""], [contenteditable="true"]'));
}

function stopEvent(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') {
    e.stopImmediatePropagation();
  }
}

function physicalKey(e: KeyboardEvent): string {
  return e.code || e.key.toLowerCase();
}

export interface KeyDispatcher {
  onKeyDown(e: KeyboardEvent): void;
  onKeyUp(e: KeyboardEvent): void;
  /** Ends a held action (window blur, unmount) */
  release(): void;
}

/** The dispatcher without the listeners (what the hook attaches; tests drive it directly) */
export function createKeyDispatcher(getOptions: () => KeyDispatcherOptions): KeyDispatcher {
  let matchState: MatchState = EMPTY_MATCH_STATE;
  let hold: { id: ActionId; key: string; stop: () => void } | null = null;

  const release = () => {
    const active = hold;
    hold = null;
    active?.stop();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const opts = getOptions();
    const keymap = opts.getKeymap ? opts.getKeymap() : keymapSignal.value;
    const ctx = { mode: opts.engine.mode.value, scope: opts.getScope() };
    const res = resolve(e, ctx, keymap, matchState);
    const editable = isEditableTarget(e);
    const modal = opts.isModalOpen();

    if (res.pending) {
      // First half of a sequence ("g g"): swallow it, unless someone is typing
      matchState = editable || modal ? EMPTY_MATCH_STATE : res.state;
      if (!editable && !modal) stopEvent(e);
      return;
    }
    matchState = res.state;
    if (!res.action) return;

    const def = actionDef(res.action);
    if (modal && !MODAL_ACTIONS.has(def.id)) return;
    if (editable && !def.allowInEditable) return;
    const handler = opts.handlers[def.id];
    if (!handler) return;

    if (def.kind === 'hold') {
      if (hold?.id === def.id) {
        // OS auto-repeat of the held key
        stopEvent(e);
        return;
      }
      release();
      const stop = handler(e);
      if (typeof stop !== 'function') return;
      hold = { id: def.id, key: physicalKey(e), stop };
      stopEvent(e);
      return;
    }

    if (e.repeat && !def.repeat) {
      stopEvent(e);
      return;
    }
    if (handler(e) === false) return;
    stopEvent(e);
    if (def.flash && opts.engine.settings.value.keyFeedback) {
      opts.engine.signalFlash(def.flash, 'key');
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (hold && physicalKey(e) === hold.key) release();
  };

  return { onKeyDown, onKeyUp, release };
}

/**
 * Attaches the dispatcher to the window. Capture phase: the in-page overlay has to see
 * keys before the host page does, and shortcuts such as Ctrl/⌘+F must be claimed
 * before the browser's own handling.
 */
export function useKeyDispatcher(options: KeyDispatcherOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const dispatcher = createKeyDispatcher(() => optionsRef.current);
    window.addEventListener('keydown', dispatcher.onKeyDown, { capture: true });
    window.addEventListener('keyup', dispatcher.onKeyUp, { capture: true });
    window.addEventListener('blur', dispatcher.release);
    return () => {
      dispatcher.release();
      window.removeEventListener('keydown', dispatcher.onKeyDown, { capture: true });
      window.removeEventListener('keyup', dispatcher.onKeyUp, { capture: true });
      window.removeEventListener('blur', dispatcher.release);
    };
  }, []);
}
