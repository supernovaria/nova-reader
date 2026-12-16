/**
 * The extension platform: chrome.storage and the background worker. Every call reads
 * the global `chrome` at call time (never captured), so tests can stub or spy on it.
 */
import type { AreaName, Platform, StorageArea, StorageChanges } from './types';

function chromeArea(name: AreaName): StorageArea {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const got = await chrome.storage[name].get(key);
      return got?.[key] as T | undefined;
    },
    set: (items) => chrome.storage[name].set(items),
    remove: (key) => chrome.storage[name].remove(key),
  };
}

export const chromePlatform: Platform = {
  kind: 'extension',
  storage: { sync: chromeArea('sync'), local: chromeArea('local') },

  onStorageChanged(cb) {
    if (!chrome.storage?.onChanged) return () => undefined;
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'sync' || area === 'local') cb(area, changes as StorageChanges);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  },

  addStats(delta) {
    // The background worker is the only writer (reader pages and the overlay race otherwise)
    try {
      if (!chrome.runtime?.sendMessage) return Promise.resolve();
      const p = chrome.runtime.sendMessage({ type: 'NOVA_STATS_ADD', ...delta }) as unknown;
      if (p && typeof (p as Promise<unknown>).then === 'function') {
        return (p as Promise<unknown>).then(
          () => undefined,
          () => undefined,
        );
      }
    } catch {
      // Extension context gone (reloaded): nothing to report to
    }
    return Promise.resolve();
  },

  workerUrl: () => (chrome.runtime?.getURL ? chrome.runtime.getURL('dist/ingest.worker.js') : ''),
};
