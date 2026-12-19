/**
 * The web reader's lazily loaded parts. The start screen paints without them; `prefetchApp`
 * starts both downloads once it has painted (or at once when the URL already asks for a
 * document), so opening one rarely waits for a chunk. Each loader is shared: one request,
 * and a failed one (offline before the service worker had cached it) can be retried.
 */

export function once<T>(load: () => Promise<T>): (() => Promise<T>) & { loaded: () => T | null } {
  let pending: Promise<T> | null = null;
  let value: T | null = null;
  const get = () => {
    pending ??= load().then(
      (v) => (value = v),
      (err: unknown) => {
        pending = null;
        throw err;
      },
    );
    return pending;
  };
  return Object.assign(get, { loaded: () => value });
}

/** The reader (ReaderEngine, ReaderApp and the stages) */
export const loadReaderView = once(() => import('./ReaderView'));

/** Turning a URL, text or file into a document (fetching, Defuddle, Readability, EPUB) */
export const loadOpenInput = once(() => import('./open-input'));

/** The settings sheet and the stats panel of the start screen */
export const loadPanels = once(() => import('./panels'));

let preloaded = false;
/**
 * `<link rel="modulepreload">` for every chunk the reader and the extractors need, from the list
 * the build writes into index.html (`<meta name="nova-preload">`): all requested at once
 * instead of one import level after another (each a round trip on a slow phone network).
 */
function preloadChunks(): void {
  if (preloaded || typeof document === 'undefined') return;
  preloaded = true;
  const list = document.querySelector<HTMLMetaElement>('meta[name="nova-preload"]')?.content.split(/\s+/) ?? [];
  for (const href of list) {
    if (!href) continue;
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = href;
    document.head.append(link);
  }
}

/** Start every lazy download now; errors surface again when the part is really needed */
export function prefetchApp(): void {
  preloadChunks();
  void loadReaderView().catch(() => undefined);
  void loadOpenInput().catch(() => undefined);
  void loadPanels().catch(() => undefined);
}

/** `prefetchApp` once the browser is idle after the first paint */
export function prefetchAppWhenIdle(): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  const later = () => (ric ? ric(prefetchApp, { timeout: 2000 }) : setTimeout(prefetchApp, 200));
  // Two frames: the start screen has been painted, not only rendered
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(later));
  else later();
}
