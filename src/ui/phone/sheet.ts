/**
 * The phone's pull-up sheet and mode menu: open state (signals, so the shell can treat
 * them as overlays and Esc can close them) and the drag maths for pulling the sheet up
 * from the bottom bar or pushing it back down.
 */
import { signal } from '@preact/signals';

/** The pull-up sheet under the phone's bottom bar */
export const phoneSheetOpen = signal(false);
/** The mode chip's four-mode menu */
export const phoneModeMenuOpen = signal(false);

export function openPhoneSheet(): void {
  phoneModeMenuOpen.value = false;
  phoneSheetOpen.value = true;
}

export function closePhoneOverlays(): boolean {
  const any = phoneSheetOpen.value || phoneModeMenuOpen.value;
  phoneSheetOpen.value = false;
  phoneModeMenuOpen.value = false;
  return any;
}

/** A finger must travel this far (px, vertically) before a press becomes a drag */
export const SHEET_DRAG_SLOP = 8;
/** Distance that commits a drag when released slowly: this share of the sheet, at most */
export const SHEET_COMMIT_SHARE = 0.25;
export const SHEET_COMMIT_MAX_PX = 90;
/** A flick this fast (px/ms) commits whatever the distance */
export const SHEET_FLICK_SPEED = 0.45;

/**
 * Where the sheet sits during a drag, as its downward offset from fully open (0 = open,
 * `height` = closed). `dy` is the finger's travel since the press (negative = up).
 */
export function sheetOffset(startOpen: boolean, dy: number, height: number): number {
  const base = startOpen ? 0 : height;
  return Math.max(0, Math.min(height, base + dy));
}

/**
 * Is the sheet open after the finger lifts? A drag from closed opens when it went up far
 * enough or was flicked up; a drag from open closes when it went down far enough or was
 * flicked down. `vy` is the finger's speed at release (px/ms, negative = up).
 */
export function sheetOpenAfterDrag(startOpen: boolean, dy: number, vy: number, height: number): boolean {
  const commit = Math.min(SHEET_COMMIT_MAX_PX, Math.max(24, height * SHEET_COMMIT_SHARE));
  if (startOpen) {
    if (vy >= SHEET_FLICK_SPEED && dy > 0) return false;
    if (vy <= -SHEET_FLICK_SPEED) return true;
    return dy < commit;
  }
  if (vy <= -SHEET_FLICK_SPEED && dy < 0) return true;
  if (vy >= SHEET_FLICK_SPEED) return false;
  return dy <= -commit;
}
