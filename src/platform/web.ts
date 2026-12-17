/**
 * The web platform: localStorage (one JSON value per key, prefixed `nova:sync:` /
 * `nova:local:`), change events from the `storage` event (other tabs) plus a local
 * notify for the writing tab (no BroadcastChannel: it would fire twice), and stats
 * written under a Web Lock with the same merge as the extension's background worker.
 * Not imported by platform/index.ts: the web entry calls setPlatform(createWebPlatform()).
 */
import { STORAGE_KEYS } from '../shared/constants';
import { applyStatsDelta, normalizeStats } from '../storage/stats-store';
import type { AreaName, Platform, StorageArea, StorageChanges } from './types';

export const WEB_STORAGE_PREFIX: Record<AreaName, string> = { sync: 'nova:sync:', local: 'nova:local:' };
const STATS_LOCK = 'nova-stats';

export interface WebPlatformOptions {
  /** Defaults to window.localStorage */
  storage?: Storage;
  /** Window to listen on for `storage` events; defaults to globalThis */
  eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  /** Ingest worker, relative to the document: the hashed `app/ingest.worker-<hash>.js` the web entry gets from the build */
  workerPath?: string;
  /** Defaults to navigator.locks when present */
  locks?: Pick<LockManager, 'request'> | null;
}

type Listener = (area: AreaName, changes: StorageChanges) => void;

function parse(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function createWebPlatform(opts: WebPlatformOptions = {}): Platform {
  const ls = (): Storage => opts.storage ?? globalThis.localStorage;
  const target = opts.eventTarget ?? (globalThis as unknown as EventTarget);
  const listeners = new Set<Listener>();

  const emit = (area: AreaName, changes: StorageChanges) => {
    if (Object.keys(changes).length === 0) return;
    // Async like chrome.storage.onChanged
    queueMicrotask(() => {
      for (const cb of [...listeners]) cb(area, changes);
    });
  };

  const area = (name: AreaName): StorageArea => {
    const prefix = WEB_STORAGE_PREFIX[name];
    return {
      get<T>(key: string): Promise<T | undefined> {
        try {
          return Promise.resolve(parse(ls().getItem(prefix + key)) as T | undefined);
        } catch {
          return Promise.resolve(undefined);
        }
      },
      set(items) {
        // Keys written before a throw (QuotaExceededError) still get their change events
        const changes: StorageChanges = {};
        try {
          for (const [key, value] of Object.entries(items)) {
            const json = JSON.stringify(value);
            const oldRaw = ls().getItem(prefix + key);
            if (json === undefined) continue;
            if (oldRaw === json) continue; // unchanged: no event
            ls().setItem(prefix + key, json);
            changes[key] = { oldValue: parse(oldRaw), newValue: JSON.parse(json) };
          }
          return Promise.resolve();
        } catch (err) {
          return Promise.reject(err);
        } finally {
          emit(name, changes);
        }
      },
      remove(key) {
        try {
          const oldRaw = ls().getItem(prefix + key);
          if (oldRaw === null) return Promise.resolve();
          ls().removeItem(prefix + key);
          emit(name, { [key]: { oldValue: parse(oldRaw) } });
          return Promise.resolve();
        } catch (err) {
          return Promise.reject(err);
        }
      },
    };
  };

  const onStorageEvent = (e: Event) => {
    const ev = e as StorageEvent;
    if (!ev.key || ev.oldValue === ev.newValue) return;
    if (opts.storage && ev.storageArea && ev.storageArea !== opts.storage) return;
    for (const name of ['sync', 'local'] as const) {
      const prefix = WEB_STORAGE_PREFIX[name];
      if (!ev.key.startsWith(prefix)) continue;
      const change: { oldValue?: unknown; newValue?: unknown } = {};
      const oldValue = parse(ev.oldValue);
      const newValue = parse(ev.newValue);
      if (oldValue !== undefined) change.oldValue = oldValue;
      if (newValue !== undefined) change.newValue = newValue;
      emit(name, { [ev.key.slice(prefix.length)]: change });
    }
  };

  const storage = { sync: area('sync'), local: area('local') };

  let fallbackChain: Promise<void> = Promise.resolve();
  const writeStats = async (delta: Parameters<Platform['addStats']>[0]) => {
    const current = normalizeStats(await storage.local.get(STORAGE_KEYS.stats));
    await storage.local.set({ [STORAGE_KEYS.stats]: applyStatsDelta(current, delta, new Date()) });
  };

  return {
    kind: 'web',
    storage,

    onStorageChanged(cb) {
      if (listeners.size === 0) target.addEventListener('storage', onStorageEvent);
      listeners.add(cb);
      return () => {
        if (!listeners.delete(cb)) return;
        if (listeners.size === 0) target.removeEventListener('storage', onStorageEvent);
      };
    },

    addStats(delta) {
      const locks =
        opts.locks !== undefined
          ? opts.locks
          : (globalThis.navigator as Navigator | undefined)?.locks ?? null;
      if (locks?.request) {
        // Serialised across every tab of this origin
        return locks.request(STATS_LOCK, () => writeStats(delta)).then(() => undefined);
      }
      fallbackChain = fallbackChain.catch(() => undefined).then(() => writeStats(delta));
      return fallbackChain;
    },

    workerUrl() {
      const path = opts.workerPath ?? 'app/ingest.worker.js';
      const base = typeof document !== 'undefined' ? document.baseURI : globalThis.location?.href;
      return base ? new URL(path, base).href : path;
    },
  };
}
