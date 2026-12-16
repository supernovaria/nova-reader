import 'fake-indexeddb/auto';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';

// Register PDF.js worker handler directly on globalThis for Workerless jsdom testing
(globalThis as unknown as { pdfjsWorker: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
  WorkerMessageHandler,
};

// Minimal DOMMatrix polyfill for pdfjs-dist inside jsdom
if (typeof globalThis.DOMMatrix === 'undefined') {
  class DOMMatrixPolyfill {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    e = 0;
    f = 0;
    m11 = 1;
    m12 = 0;
    m21 = 0;
    m22 = 1;
    m41 = 0;
    m42 = 0;
    is2D = true;
    isIdentity = true;

    constructor(init?: string | number[]) {
      if (Array.isArray(init) && init.length >= 6) {
        [this.a, this.b, this.c, this.d, this.e, this.f] = init;
        this.m11 = this.a;
        this.m12 = this.b;
        this.m21 = this.c;
        this.m22 = this.d;
        this.m41 = this.e;
        this.m42 = this.f;
      }
    }

    multiply(): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill();
    }
    translate(): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill();
    }
    scale(): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill();
    }
    inverse(): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill();
    }
    transformPoint(pt?: { x?: number; y?: number }) {
      return { x: pt?.x ?? 0, y: pt?.y ?? 0, z: 0, w: 1 };
    }
  }
  (globalThis as unknown as { DOMMatrix: typeof DOMMatrixPolyfill }).DOMMatrix = DOMMatrixPolyfill;
}

// Minimal Chrome Extension API mock for unit/integration tests
function createStorageAreaMock() {
  const store = new Map<string, unknown>();
  return {
    get(
      keys?: string | string[] | Record<string, unknown> | null,
      callback?: (items: Record<string, unknown>) => void,
    ): Promise<Record<string, unknown>> {
      const result: Record<string, unknown> = {};
      if (keys == null) {
        for (const [k, v] of store.entries()) result[k] = v;
      } else if (typeof keys === 'string') {
        if (store.has(keys)) result[keys] = store.get(keys);
      } else if (Array.isArray(keys)) {
        for (const k of keys) {
          if (store.has(k)) result[k] = store.get(k);
        }
      } else {
        for (const [k, def] of Object.entries(keys)) {
          result[k] = store.has(k) ? store.get(k) : def;
        }
      }
      callback?.(result);
      return Promise.resolve(result);
    },
    set(items: Record<string, unknown>, callback?: () => void): Promise<void> {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
      callback?.();
      return Promise.resolve();
    },
    remove(keys: string | string[], callback?: () => void): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
      callback?.();
      return Promise.resolve();
    },
    clear(callback?: () => void): Promise<void> {
      store.clear();
      callback?.();
      return Promise.resolve();
    },
  };
}

if (typeof (globalThis as { chrome?: unknown }).chrome === 'undefined') {
  const messageListeners = new Set<(...args: unknown[]) => unknown>();
  const storageChangeListeners = new Set<(...args: unknown[]) => unknown>();

  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      sync: createStorageAreaMock(),
      local: createStorageAreaMock(),
      onChanged: {
        addListener: (fn: (...args: unknown[]) => unknown) => storageChangeListeners.add(fn),
        removeListener: (fn: (...args: unknown[]) => unknown) => storageChangeListeners.delete(fn),
        hasListener: (fn: (...args: unknown[]) => unknown) => storageChangeListeners.has(fn),
      },
    },
    runtime: {
      id: 'test-nova-reader-extension',
      lastError: undefined,
      getURL: (path: string) => `chrome-extension://test-nova-reader-extension/${path.replace(/^\/+/, '')}`,
      sendMessage: async () => undefined,
      onMessage: {
        addListener: (fn: (...args: unknown[]) => unknown) => messageListeners.add(fn),
        removeListener: (fn: (...args: unknown[]) => unknown) => messageListeners.delete(fn),
        hasListener: (fn: (...args: unknown[]) => unknown) => messageListeners.has(fn),
      },
    },
  };
}

// jsdom has no element scrolling; give scrollTo a minimal, synchronous implementation
if (typeof Element !== 'undefined' && !Element.prototype.scrollTo) {
  Element.prototype.scrollTo = function scrollTo(this: Element, arg?: ScrollToOptions | number, y?: number) {
    const top = typeof arg === 'object' ? arg?.top : y;
    if (typeof top === 'number') (this as HTMLElement).scrollTop = top;
  } as Element['scrollTo'];
}

// jsdom has no 2D canvas; answer null quietly (instead of a "not implemented" error log)
// so canvas code takes its no-context path in tests.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext'];
}

// Node 25+ defines its own (empty, file-less) localStorage / sessionStorage globals,
// which hide jsdom's; put jsdom's back so web-platform code sees a working Storage.
{
  const dom = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom;
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (dom && !(globalThis as Record<string, unknown>)[name]) {
      Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
    }
  }
}
