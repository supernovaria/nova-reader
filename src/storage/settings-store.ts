import { signal, type ReadonlySignal } from '@preact/signals';
import { STORAGE_KEYS } from '../shared/constants';
import { migrateLegacyKeys, sanitizeKeymap, type Keymap } from '../shared/keymap';
import { DEFAULT_SETTINGS, validateSettings, type NovaSettings } from '../shared/settings';
import type { ActionId } from '../shared/actions';
import { platform, type AreaName, type StorageChanges } from '../platform';

const SYNC_DEBOUNCE_MS = 500;
const KEYMAP_VERSION = 1;

const _settings = signal<NovaSettings>({ ...DEFAULT_SETTINGS });
const _keymap = signal<Keymap>({});

export const settingsSignal: ReadonlySignal<NovaSettings> = _settings;

const _saveError = signal<string | null>(null);
/**
 * Why the last settings write failed (e.g. "browser storage is full"), or null once a write
 * succeeds. The unsaved settings stay dirty, so the next write retries them.
 */
export const settingsSaveError: ReadonlySignal<string | null> = _saveError;

function describeSaveError(err: unknown): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/quota/i.test(name) || /quota|storage is full|exceeded/i.test(message)) return 'browser storage is full';
  return message || 'storage is unavailable';
}
/** Key overrides (see shared/keymap.ts); empty means every action has its default keys */
export const keymapSignal: ReadonlySignal<Keymap> = _keymap;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;
let lastWrittenJson = '';
let settingsDirty = false;
let keymapDirty = false;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export interface LoadedSettings {
  settings: NovaSettings;
  keymap: Keymap;
  /** Came from the v2 keys: store it under the v3 keys */
  migrated: boolean;
}

/**
 * Settings and keymap from whatever the sync storage area holds. The v3 keys win; the
 * v2 keys are only used while no v3 settings exist (first run after the update).
 * A v2 install on another synced machine keeps rewriting the v2 keys and drops what
 * it doesn't know, which is why v3 never reads them again once it has its own.
 */
export function readStoredSettings(stored: Record<string, unknown> | undefined): LoadedSettings {
  const v3 = asRecord(stored?.[STORAGE_KEYS.settings]);
  const storedKeymap = asRecord(stored?.[STORAGE_KEYS.keymap]);
  if (v3) {
    return { settings: validateSettings(v3), keymap: sanitizeKeymap(storedKeymap?.overrides), migrated: false };
  }
  const legacy = asRecord(stored?.[STORAGE_KEYS.legacySettings[0]]) ?? asRecord(stored?.[STORAGE_KEYS.legacySettings[1]]);
  if (legacy) {
    return {
      settings: validateSettings(legacy),
      keymap: storedKeymap ? sanitizeKeymap(storedKeymap.overrides) : migrateLegacyKeys(legacy),
      migrated: true,
    };
  }
  return { settings: { ...DEFAULT_SETTINGS }, keymap: sanitizeKeymap(storedKeymap?.overrides), migrated: false };
}

export const SETTINGS_STORAGE_KEYS: string[] = [
  STORAGE_KEYS.settings,
  STORAGE_KEYS.keymap,
  ...STORAGE_KEYS.legacySettings,
];

function handleStorageChanged(areaName: AreaName, changes: StorageChanges): void {
  if (areaName !== 'sync') return;
  const change = changes[STORAGE_KEYS.settings];
  const next = asRecord(change?.newValue);
  if (next) {
    const validated = validateSettings(next);
    const json = JSON.stringify(validated);
    if (!(json === lastWrittenJson && json === JSON.stringify(_settings.value))) {
      _settings.value = validated;
    }
  }
  const keymapChange = changes[STORAGE_KEYS.keymap];
  if (keymapChange) {
    const overrides = sanitizeKeymap(asRecord(keymapChange.newValue)?.overrides);
    const json = JSON.stringify(overrides);
    if (json !== JSON.stringify(_keymap.value)) _keymap.value = overrides;
  }
}

async function readSyncKeys(keys: readonly string[]): Promise<Record<string, unknown>> {
  const sync = platform().storage.sync;
  const values = await Promise.all(keys.map((k) => sync.get(k)));
  const out: Record<string, unknown> = {};
  keys.forEach((k, i) => {
    if (values[i] !== undefined) out[k] = values[i];
  });
  return out;
}

export async function initSettingsStore(): Promise<NovaSettings> {
  try {
    const stored = await readSyncKeys(SETTINGS_STORAGE_KEYS);
    const loaded = readStoredSettings(stored);
    _settings.value = loaded.settings;
    _keymap.value = loaded.keymap;
    if (loaded.migrated) {
      settingsDirty = true;
      keymapDirty = true;
      await flushSettingsSync();
    }
  } catch {
    _settings.value = { ...DEFAULT_SETTINGS };
    _keymap.value = {};
  }

  if (!unsubscribe) unsubscribe = platform().onStorageChanged(handleStorageChanged);
  return _settings.value;
}

export function flushSettingsSync(): Promise<void> {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  // Only the v3 keys are ever written; the v2 keys stay as the old build left them
  const items: Record<string, unknown> = {};
  const writingSettings = settingsDirty || !keymapDirty;
  const writingKeymap = keymapDirty;
  if (writingSettings) {
    const snapshot = _settings.value;
    lastWrittenJson = JSON.stringify(snapshot);
    items[STORAGE_KEYS.settings] = snapshot;
  }
  if (writingKeymap) {
    items[STORAGE_KEYS.keymap] = { v: KEYMAP_VERSION, overrides: _keymap.value };
  }
  settingsDirty = false;
  keymapDirty = false;
  // A failed write keeps what it was writing dirty, so the next flush (any later change) retries it
  const failed = (err: unknown) => {
    if (writingSettings) settingsDirty = true;
    if (writingKeymap) keymapDirty = true;
    _saveError.value = describeSaveError(err);
  };
  try {
    return platform()
      .storage.sync.set(items)
      .then(() => {
        _saveError.value = null;
      }, failed);
  } catch (err) {
    failed(err);
    return Promise.resolve();
  }
}

function scheduleFlush(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flushSettingsSync();
  }, SYNC_DEBOUNCE_MS);
}

export function updateSettings(patch: Partial<NovaSettings>): void {
  _settings.value = { ..._settings.value, ...patch };
  settingsDirty = true;
  scheduleFlush();
}

/** Replaces all key overrides */
export function setKeymap(next: Keymap): void {
  _keymap.value = sanitizeKeymap(next);
  keymapDirty = true;
  scheduleFlush();
}

/** Sets the keys of one action; null goes back to its default keys, [] unbinds it */
export function setActionKeys(id: ActionId, keys: string[] | null): void {
  const next: Keymap = { ..._keymap.value };
  if (keys === null) delete next[id];
  else next[id] = keys;
  setKeymap(next);
}

export function disposeSettingsStore(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  unsubscribe?.();
  unsubscribe = null;
}

/** Small per-device UI state (which settings groups are open, the advanced toggle) */
export async function readUiState(): Promise<Record<string, unknown>> {
  try {
    return asRecord(await platform().storage.local.get(STORAGE_KEYS.uiState)) ?? {};
  } catch {
    return {};
  }
}

export async function writeUiState(patch: Record<string, unknown>): Promise<void> {
  const current = await readUiState();
  await platform().storage.local.set({ [STORAGE_KEYS.uiState]: { ...current, ...patch } }).catch(() => undefined);
}
