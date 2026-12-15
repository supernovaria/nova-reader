import { signal, type ReadonlySignal } from '@preact/signals';
import {
  DEFAULT_SETTINGS,
  migrateV1Settings,
  type NovaSettings,
} from '../shared/settings';

const SYNC_DEBOUNCE_MS = 500;

const _settings = signal<NovaSettings>({ ...DEFAULT_SETTINGS });

export const settingsSignal: ReadonlySignal<NovaSettings> = _settings;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let listenerAttached = false;
let lastWrittenJson = '';

function extractRawSettings(stored: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!stored) return null;
  const candidate = stored.novaSettings ?? stored.rsvpSettings;
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  return null;
}

function handleStorageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== 'sync') return;
  const change = changes.novaSettings ?? changes.rsvpSettings;
  if (!change || !change.newValue || typeof change.newValue !== 'object') return;
  const migrated = migrateV1Settings(change.newValue as Record<string, unknown>);
  const json = JSON.stringify(migrated);
  if (json === lastWrittenJson && json === JSON.stringify(_settings.value)) {
    return;
  }
  _settings.value = migrated;
}

export async function initSettingsStore(): Promise<NovaSettings> {
  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    try {
      const stored = await chrome.storage.sync.get(['novaSettings', 'rsvpSettings']);
      const raw = extractRawSettings(stored);
      _settings.value = raw ? migrateV1Settings(raw) : { ...DEFAULT_SETTINGS };
    } catch {
      _settings.value = { ...DEFAULT_SETTINGS };
    }

    if (!listenerAttached && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChanged);
      listenerAttached = true;
    }
  }
  return _settings.value;
}

export function flushSettingsSync(): Promise<void> {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return Promise.resolve();
  }
  const snapshot = _settings.value;
  lastWrittenJson = JSON.stringify(snapshot);
  return chrome.storage.sync
    .set({ novaSettings: snapshot, rsvpSettings: snapshot })
    .catch(() => undefined);
}

export function updateSettings(patch: Partial<NovaSettings>): void {
  _settings.value = { ..._settings.value, ...patch };
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flushSettingsSync();
  }, SYNC_DEBOUNCE_MS);
}

export function disposeSettingsStore(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (listenerAttached && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.removeListener(handleStorageChanged);
    listenerAttached = false;
  }
}
