import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { platform, setPlatform, type StorageChanges } from '../src/platform';
import { chromePlatform } from '../src/platform/chrome';
import { noopPlatform } from '../src/platform/noop';
import { createWebPlatform } from '../src/platform/web';
import { STORAGE_KEYS } from '../src/shared/constants';
import type { NovaDocument } from '../src/shared/types';
import * as idb from '../src/storage/idb-store';
import {
  disposeSettingsStore,
  flushSettingsSync,
  initSettingsStore,
  readUiState,
  settingsSaveError,
  setKeymap,
  settingsSignal,
  updateSettings,
  writeUiState,
} from '../src/storage/settings-store';
import { loadStats, onStatsChanged, sendStatsDelta } from '../src/storage/stats-store';
import { storageClient } from '../src/storage/storage-client';
import { setPendingPlay, takePendingPlay } from '../src/storage/pending-play';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A Storage whose setItem throws QuotaExceededError while `full` is set (optionally only for some keys) */
function quotaStorage() {
  const map = new Map<string, string>();
  const state = { full: false as boolean | ((key: string) => boolean) };
  const storage = {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const full = typeof state.full === 'function' ? state.full(k) : state.full;
      if (full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as Storage;
  return { storage, map, state };
}

afterEach(() => {
  setPlatform(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('platform() resolution', () => {
  it('uses chrome when chrome.storage.sync exists (the test setup mocks it)', () => {
    expect(platform()).toBe(chromePlatform);
    expect(platform().kind).toBe('extension');
  });

  it('a setPlatform value takes precedence; null goes back to detection', () => {
    const web = createWebPlatform();
    setPlatform(web);
    expect(platform()).toBe(web);
    setPlatform(null);
    expect(platform()).toBe(chromePlatform);
  });

  it('falls back to the no-op platform without chrome.storage (window.chrome alone is not enough)', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });
    expect(platform()).toBe(noopPlatform);
    expect(await platform().storage.local.get('x')).toBeUndefined();
    expect(platform().workerUrl()).toBe('');
  });
});

describe('chrome platform', () => {
  it('reads and writes single keys of chrome.storage', async () => {
    const p = chromePlatform;
    await p.storage.local.set({ a: { n: 1 } });
    expect(await chrome.storage.local.get('a')).toEqual({ a: { n: 1 } });
    expect(await p.storage.local.get('a')).toEqual({ n: 1 });
    await p.storage.local.remove('a');
    expect(await p.storage.local.get('a')).toBeUndefined();
  });

  it('subscribes to chrome.storage.onChanged and unsubscribes', () => {
    const add = vi.spyOn(chrome.storage.onChanged, 'addListener');
    const off = chromePlatform.onStorageChanged(() => undefined);
    const listener = add.mock.calls[0][0];
    expect(chrome.storage.onChanged.hasListener(listener)).toBe(true);
    off();
    expect(chrome.storage.onChanged.hasListener(listener)).toBe(false);
  });

  it('passes sync/local changes on and drops other areas', () => {
    const add = vi.spyOn(chrome.storage.onChanged, 'addListener');
    const seen: [string, StorageChanges][] = [];
    const off = chromePlatform.onStorageChanged((area, changes) => seen.push([area, changes]));
    const listener = add.mock.calls[0][0] as (c: StorageChanges, a: string) => void;
    listener({ k: { newValue: 1 } }, 'local');
    listener({ k: { newValue: 2 } }, 'managed');
    expect(seen).toEqual([['local', { k: { newValue: 1 } }]]);
    off();
  });

  it('addStats sends NOVA_STATS_ADD to the background', async () => {
    const send = vi.spyOn(chrome.runtime, 'sendMessage');
    await chromePlatform.addStats({ day: '2026-12-16', words: 5, activeMs: 100 });
    expect(send).toHaveBeenCalledWith({ type: 'NOVA_STATS_ADD', day: '2026-12-16', words: 5, activeMs: 100 });
    send.mockRestore();
  });

  it('workerUrl is the extension URL of the ingest worker', () => {
    expect(chromePlatform.workerUrl()).toBe('chrome-extension://test-nova-reader-extension/dist/ingest.worker.js');
  });
});

describe('web platform', () => {
  it('stores JSON under nova:sync: / nova:local: prefixes', async () => {
    const p = createWebPlatform();
    await p.storage.sync.set({ novaSettingsV3: { wpm: 400 } });
    await p.storage.local.set({ novaStats: { v: 1 } });
    expect(localStorage.getItem('nova:sync:novaSettingsV3')).toBe('{"wpm":400}');
    expect(localStorage.getItem('nova:local:novaStats')).toBe('{"v":1}');
    expect(await p.storage.sync.get('novaSettingsV3')).toEqual({ wpm: 400 });
    expect(await p.storage.local.get('novaSettingsV3')).toBeUndefined();
    await p.storage.sync.remove('novaSettingsV3');
    expect(localStorage.getItem('nova:sync:novaSettingsV3')).toBeNull();
  });

  it('a corrupt value reads as undefined', async () => {
    localStorage.setItem('nova:local:x', '{nope');
    expect(await createWebPlatform().storage.local.get('x')).toBeUndefined();
  });

  it('notifies the writing tab, only when a value actually changed', async () => {
    const p = createWebPlatform();
    const seen: [string, StorageChanges][] = [];
    const off = p.onStorageChanged((area, changes) => seen.push([area, changes]));
    await p.storage.sync.set({ a: 1 });
    await tick();
    await p.storage.sync.set({ a: 1 }); // same value: no event
    await tick();
    await p.storage.sync.set({ a: 2, b: 'x' });
    await tick();
    await p.storage.local.remove('missing'); // nothing there: no event
    await p.storage.sync.remove('b');
    await tick();
    expect(seen).toEqual([
      ['sync', { a: { oldValue: undefined, newValue: 1 } }],
      ['sync', { a: { oldValue: 1, newValue: 2 }, b: { oldValue: undefined, newValue: 'x' } }],
      ['sync', { b: { oldValue: 'x' } }],
    ]);
    off();
  });

  it('turns storage events from other tabs into changes, ignoring foreign keys', async () => {
    const p = createWebPlatform();
    const seen: [string, StorageChanges][] = [];
    const off = p.onStorageChanged((area, changes) => seen.push([area, changes]));
    const fire = (key: string | null, oldValue: string | null, newValue: string | null) =>
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage }));
    fire('nova:local:novaStats', null, '{"v":1}');
    fire('other-app', null, '1');
    fire('nova:sync:k', '1', '1'); // unchanged
    fire(null, null, null); // clear()
    fire('nova:sync:k', '1', null);
    await tick();
    expect(seen).toEqual([
      ['local', { novaStats: { newValue: { v: 1 } } }],
      ['sync', { k: { oldValue: 1 } }],
    ]);
    off();
    fire('nova:sync:k', null, '2');
    await tick();
    expect(seen).toHaveLength(2);
  });

  it('adds stats under a Web Lock with the stats-store merge', async () => {
    // A minimal exclusive lock: callbacks run one after another
    const names: string[] = [];
    let held: Promise<unknown> = Promise.resolve();
    const locks = {
      request: ((name: string, cb: () => Promise<void>) => {
        names.push(name);
        const run = held.then(() => cb());
        held = run.catch(() => undefined);
        return run;
      }) as unknown as LockManager['request'],
    };
    const p = createWebPlatform({ locks });
    const day = '2026-12-16';
    await Promise.all([
      p.addStats({ day, words: 100, activeMs: 1000 }),
      p.addStats({ day, words: 50, activeMs: 500, finished: true }),
    ]);
    expect(names).toEqual(['nova-stats', 'nova-stats']);
    const stored = (await p.storage.local.get(STORAGE_KEYS.stats)) as { total: unknown; days: Record<string, unknown> };
    expect(stored.total).toEqual({ w: 150, ms: 1500, f: 1 });
    expect(stored.days[day]).toEqual({ w: 150, ms: 1500, f: 1 });
  });

  it('serialises concurrent stats writes without Web Locks', async () => {
    const p = createWebPlatform({ locks: null });
    const day = '2026-12-16';
    await Promise.all([1, 2, 3, 4].map((n) => p.addStats({ day, words: n * 10, activeMs: 100 })));
    const stored = (await p.storage.local.get(STORAGE_KEYS.stats)) as { total: { w: number; ms: number } };
    expect(stored.total).toMatchObject({ w: 100, ms: 400 });
  });

  it('resolves the worker relative to the document', () => {
    expect(createWebPlatform().workerUrl()).toBe(new URL('app/ingest.worker.js', document.baseURI).href);
    expect(createWebPlatform({ workerPath: 'w.js' }).workerUrl()).toBe(new URL('w.js', document.baseURI).href);
  });
});

describe('web storage write failures', () => {
  it('a multi-key set that throws part way still reports the keys it wrote', async () => {
    const q = quotaStorage();
    q.state.full = (k) => k.endsWith(':b');
    const p = createWebPlatform({ storage: q.storage });
    const seen: StorageChanges[] = [];
    p.onStorageChanged((_area, changes) => seen.push(changes));
    await expect(p.storage.sync.set({ a: 1, b: 2, c: 3 })).rejects.toThrow(/quota/i);
    await tick();
    expect(seen).toEqual([{ a: { oldValue: undefined, newValue: 1 } }]);
    expect(q.map.get('nova:sync:a')).toBe('1');
    expect(q.map.has('nova:sync:b')).toBe(false);
  });
});

describe('shared stores on the web platform', () => {
  beforeEach(() => {
    disposeSettingsStore();
  });
  afterEach(() => {
    disposeSettingsStore();
  });

  it('settings load, save and follow other tabs; own writes do not echo', async () => {
    const p = createWebPlatform();
    setPlatform(p);
    localStorage.setItem('nova:sync:novaSettingsV3', JSON.stringify({ wpm: 420 }));
    await initSettingsStore();
    expect(settingsSignal.value.wpm).toBe(420);

    updateSettings({ wpm: 500 });
    const before = settingsSignal.value;
    await flushSettingsSync();
    await tick();
    expect(JSON.parse(localStorage.getItem('nova:sync:novaSettingsV3')!).wpm).toBe(500);
    expect(settingsSignal.value).toBe(before); // the local notify of our own write is ignored

    const next = JSON.stringify({ ...JSON.parse(localStorage.getItem('nova:sync:novaSettingsV3')!), wpm: 222 });
    const old = localStorage.getItem('nova:sync:novaSettingsV3');
    localStorage.setItem('nova:sync:novaSettingsV3', next);
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nova:sync:novaSettingsV3', oldValue: old, newValue: next, storageArea: localStorage }),
    );
    await tick();
    expect(settingsSignal.value.wpm).toBe(222);
  });

  it('a full storage keeps settings dirty, says so, and the next write retries them', async () => {
    const q = quotaStorage();
    setPlatform(createWebPlatform({ storage: q.storage }));
    await initSettingsStore();
    q.state.full = true;
    updateSettings({ wpm: 510 });
    await flushSettingsSync();
    expect(settingsSaveError.value).toBe('browser storage is full');
    expect(q.map.has('nova:sync:novaSettingsV3')).toBe(false);
    // Still dirty: a later keymap-only change writes the settings too once there is room
    q.state.full = false;
    setKeymap({});
    await flushSettingsSync();
    expect(q.map.has('nova:sync:novaKeymap')).toBe(true);
    expect(JSON.parse(q.map.get('nova:sync:novaSettingsV3')!).wpm).toBe(510);
    expect(settingsSaveError.value).toBeNull();
  });

  it('ui state and pending play use local storage', async () => {
    setPlatform(createWebPlatform());
    await writeUiState({ advanced: true });
    expect(await readUiState()).toEqual({ advanced: true });
    await setPendingPlay('doc-1');
    expect(await takePendingPlay('doc-2')).toBe(false);
    expect(await takePendingPlay('doc-1')).toBe(true);
    expect(await takePendingPlay('doc-1')).toBe(false);
  });

  it('stats: sendStatsDelta writes directly and onStatsChanged fires', async () => {
    setPlatform(createWebPlatform({ locks: null }));
    const seen: number[] = [];
    const off = onStatsChanged((d) => seen.push(d.total.w));
    sendStatsDelta({ day: '2026-12-16', words: 42, activeMs: 1000 });
    await vi.waitFor(async () => expect((await loadStats()).total.w).toBe(42));
    await tick();
    expect(seen).toEqual([42]);
    off();
  });

  it('storage-client uses IndexedDB directly on the web', async () => {
    setPlatform(createWebPlatform());
    const send = vi.spyOn(chrome.runtime, 'sendMessage');
    const { setForceRpcForTest } = await import('../src/storage/storage-client');
    setForceRpcForTest(true); // not an extension origin
    try {
      expect(await storageClient.getSession('nope')).toBeUndefined();
      expect(send).not.toHaveBeenCalled();
    } finally {
      setForceRpcForTest(false);
      send.mockRestore();
    }
  });
});

describe('deleteDocument', () => {
  beforeEach(async () => {
    await idb.resetDbConnectionForTest();
    indexedDB.deleteDatabase('nova-reader-v2');
  });

  const doc = (id: string): NovaDocument =>
    ({
      id,
      meta: { sourceType: 'html', title: id, createdAt: 1 },
      blocks: [],
      headings: [],
      footnotes: {},
      tokens: [],
      sentenceStarts: [],
      chunks2: [],
      chunks3: [],
    }) as unknown as NovaDocument;

  it('removes the document, its session and its highlights, and nothing else', async () => {
    for (const id of ['a', 'b']) {
      await idb.saveDocument(doc(id));
      await idb.saveSession({ docId: id, title: id, tokenIndex: 0, totalTokens: 1, mode: 'prose', updatedAt: 1 });
      await idb.saveHighlight({ id: `${id}-h1`, docId: id, startToken: 0, endToken: 0, text: 'x', createdAt: 1 });
      await idb.saveHighlight({ id: `${id}-h2`, docId: id, startToken: 1, endToken: 1, text: 'y', createdAt: 2 });
    }
    await storageClient.deleteDocument('a');
    expect(await idb.getDocument('a')).toBeUndefined();
    expect(await idb.getSession('a')).toBeUndefined();
    expect(await idb.getHighlights('a')).toEqual([]);
    expect(await idb.getDocument('b')).toBeDefined();
    expect(await idb.getSession('b')).toBeDefined();
    expect(await idb.getHighlights('b')).toHaveLength(2);
    expect((await storageClient.getRecentSessions()).map((s) => s.docId)).toEqual(['b']);
  });

  it('is not offered over RPC (content script)', async () => {
    const { setForceRpcForTest } = await import('../src/storage/storage-client');
    setForceRpcForTest(true);
    try {
      await expect(storageClient.deleteDocument('a')).rejects.toThrow(/only available/);
    } finally {
      setForceRpcForTest(false);
    }
  });
});
