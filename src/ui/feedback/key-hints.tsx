/**
 * Shortcut hints on the controls themselves: every control's tooltip names its
 * current keys, and small key caps appear beside the controls while the shortcuts
 * key (`?` by default) is held or the shortcut table is open.
 */
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { ActionId } from '../../shared/actions';
import { eventToChord, formatKey, keysFor, type Keymap } from '../../shared/keymap';
import { keymapSignal } from '../../storage/settings-store';
import { keyHelpOpen } from '../overlay-state';

/** The shortcuts key is held down right now */
export const keyHintsHeld = signal(false);

export function keysText(id: ActionId, keymap: Keymap = keymapSignal.value, max = 2): string {
  return keysFor(id, keymap)
    .slice(0, max)
    .map((k) => formatKey(k))
    .join(' or ');
}

/** "Slower (S or ,)": a tooltip that always names the current keys */
export function withKeys(label: string, ...ids: ActionId[]): string {
  const keys = ids.map((id) => keysText(id)).filter(Boolean);
  return keys.length > 0 ? `${label} (${keys.join(' / ')})` : label;
}

export function hintsVisible(showKeyHints: boolean): boolean {
  return showKeyHints && (keyHintsHeld.value || keyHelpOpen.value);
}

/** Small key caps for one action; positioned outside the control, never resizing it */
export function KeyCaps(props: { id: ActionId; max?: number }) {
  const keys = keysFor(props.id, keymapSignal.value).slice(0, props.max ?? 2);
  if (keys.length === 0) return null;
  return (
    <span class="nova-key-caps" aria-hidden="true">
      {keys.map((k) => (
        <kbd key={k} class="nova-key-cap">
          {formatKey(k)}
        </kbd>
      ))}
    </span>
  );
}

/**
 * Watches (never consumes) the shortcuts key so the caps show while it is held. The
 * key dispatcher still handles the press itself (it toggles the shortcut table).
 */
export function useKeyHintsHold(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let heldChord: string | null = null;
    const onDown = (e: KeyboardEvent) => {
      const chord = eventToChord(e);
      if (keysFor('help.keys', keymapSignal.value).includes(chord)) {
        heldChord = chord;
        keyHintsHeld.value = true;
      }
    };
    const end = () => {
      heldChord = null;
      keyHintsHeld.value = false;
    };
    const onUp = (e: KeyboardEvent) => {
      if (heldChord === null) return;
      // `?` is Shift+/ on most layouts: releasing either half ends the hold
      if (e.key === 'Shift' || eventToChord(e) === heldChord || e.key === heldChord) end();
    };
    window.addEventListener('keydown', onDown, { capture: true, passive: true });
    window.addEventListener('keyup', onUp, { capture: true, passive: true });
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('keydown', onDown, { capture: true });
      window.removeEventListener('keyup', onUp, { capture: true });
      window.removeEventListener('blur', end);
      end();
    };
  }, []);
}
