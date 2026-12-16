/**
 * State shared by the settings surfaces (simple panel, all-settings sheet, options
 * page, key editor, `?` table), plus the keyboard guard that keeps reader shortcuts
 * from firing while a settings sheet or the key recorder has the keyboard.
 */
import { signal } from '@preact/signals';
import { keysFor, normalizeBinding, eventToChord } from '../../shared/keymap';
import { keymapSignal, readUiState, writeUiState } from '../../storage/settings-store';
import { settingsSheetOpen } from '../overlay-state';

/**
 * "Advanced" switch of the simple panel: when on, the reader's settings button opens
 * All settings straight away instead of the simple panel. Per device (storage.local).
 */
export const advancedSettings = signal(false);

/** Group the sheet should scroll to when it next opens (e.g. 'keyboard' from the `?` table) */
export const settingsFocusGroup = signal<string | null>(null);

/** Groups the reader closed in All settings; kept per device */
export const closedSettingGroups = signal<readonly string[]>([]);

let uiStateLoaded = false;

/** Loads the per-device UI state once (no-op outside the extension) */
export function loadSettingsUiState(): void {
  if (uiStateLoaded) return;
  uiStateLoaded = true;
  void readUiState().then((state) => {
    if (typeof state.advancedSettings === 'boolean') advancedSettings.value = state.advancedSettings;
    if (Array.isArray(state.closedSettingGroups)) {
      closedSettingGroups.value = state.closedSettingGroups.filter((g): g is string => typeof g === 'string');
    }
  });
}

export function setAdvancedSettings(on: boolean): void {
  advancedSettings.value = on;
  void writeUiState({ advancedSettings: on });
}

export function setClosedSettingGroups(groups: readonly string[]): void {
  closedSettingGroups.value = groups;
  void writeUiState({ closedSettingGroups: [...groups] });
}

export function openAllSettings(group?: string): void {
  settingsFocusGroup.value = group ?? null;
  settingsSheetOpen.value = true;
}

/**
 * The key recorder: while set, the next key press goes to `onKey` and nowhere else.
 * Return value of onKey: true to keep recording (e.g. waiting for a second chord).
 */
export interface KeyRecorder {
  onKey: (e: KeyboardEvent) => void;
}

let activeRecorder: KeyRecorder | null = null;

export function startKeyRecording(recorder: KeyRecorder): void {
  activeRecorder = recorder;
}

export function stopKeyRecording(recorder?: KeyRecorder): void {
  if (!recorder || activeRecorder === recorder) activeRecorder = null;
}

export function isKeyRecording(): boolean {
  return activeRecorder !== null;
}

function stopAll(e: KeyboardEvent): void {
  e.stopPropagation();
  e.stopImmediatePropagation();
}

/**
 * Capture-phase guard on the window. It is installed when this module loads, i.e.
 * before the reader mounts its key dispatcher, so it runs first:
 * - while recording, every key goes to the recorder only;
 * - while the All settings sheet is open, reader shortcuts are held back (typing,
 *   Tab, Space on a focused switch keep their normal browser behaviour), except
 *   Escape and the "All settings" shortcut, which close the sheet.
 */
export function guardKeyDown(e: KeyboardEvent): void {
  if (activeRecorder) {
    e.preventDefault();
    stopAll(e);
    activeRecorder.onKey(e);
    return;
  }
  if (!settingsSheetOpen.value) return;
  if (e.key === 'Escape') return;
  const chord = eventToChord(e);
  if (chord && keysFor('settings.open', keymapSignal.value).some((k) => normalizeBinding(k) === chord)) return;
  stopAll(e);
}

const GUARD_FLAG = '__novaSettingsKeyGuard';

export function installKeyGuard(target: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (!target) return;
  const rec = target as unknown as Record<string, unknown>;
  if (rec[GUARD_FLAG]) return;
  rec[GUARD_FLAG] = true;
  target.addEventListener('keydown', guardKeyDown, { capture: true });
}

installKeyGuard();
