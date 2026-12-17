/**
 * Fetching a web page for the web reader (the extension never fetches: it captures the
 * live DOM). Direct fetch first, then each CORS proxy in turn, every attempt with its own
 * timeout. Privacy: a proxy only ever receives the target URL; requests carry no
 * credentials, no referrer and no custom headers.
 */
import { arxivCandidates } from './arxiv';

export interface FetchRoute {
  name: string;
  /** The request URL for `target`; null means fetch the target itself */
  build: ((target: string) => string) | null;
}

export const DIRECT_ROUTE: FetchRoute = { name: 'direct', build: null };

/** Public CORS proxies, tried in order after the direct fetch */
export const DEFAULT_PROXIES: readonly FetchRoute[] = [
  { name: 'allorigins', build: (t) => `https://api.allorigins.win/raw?url=${encodeURIComponent(t)}` },
  { name: 'corsproxy.io', build: (t) => `https://corsproxy.io/?url=${encodeURIComponent(t)}` },
];

export const DEFAULT_TIMEOUT_MS = 15_000;

export type FetchedPage =
  | { kind: 'html'; html: string; url: string; route: string }
  | { kind: 'pdf'; buffer: ArrayBuffer; url: string; route: string }
  | { kind: 'text'; text: string; url: string; route: string };

export interface FetchAttempt {
  url: string;
  route: string;
  error: string;
}

export class FetchPageError extends Error {
  constructor(
    message: string,
    readonly attempts: FetchAttempt[],
  ) {
    super(message);
    this.name = 'FetchPageError';
  }
}

export interface FetchPageOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  proxies?: readonly FetchRoute[];
  signal?: AbortSignal;
  /** Progress line for the UI ("Fetching via allorigins…") */
  onStatus?: (text: string) => void;
}

/** A URL typed or pasted on its own: http(s) links and bare "example.com/path" forms */
export function asFetchableUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^https?:\/\//i.test(s) ? s : /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i.test(s) ? `https://${s}` : null;
  if (!withScheme) return null;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return u.href;
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function looksLikePdf(contentType: string, url: string): boolean {
  return /application\/pdf/i.test(contentType) || (/\.pdf(?:$|[?#])/i.test(url) && !/html/i.test(contentType));
}

async function attempt(
  target: string,
  route: FetchRoute,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  outer?: AbortSignal,
): Promise<FetchedPage> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuter = () => ctrl.abort();
  outer?.addEventListener('abort', onOuter);
  try {
    const requestUrl = route.build ? route.build(target) : target;
    const res = await fetchImpl(requestUrl, {
      signal: ctrl.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Base for relative links: where a direct fetch ended up; through a proxy, the target
    const finalUrl = !route.build && res.url ? res.url : target;
    const type = res.headers.get('content-type') ?? '';
    if (looksLikePdf(type, finalUrl)) {
      const buffer = await res.arrayBuffer();
      const head = new Uint8Array(buffer.slice(0, 5));
      if (String.fromCharCode(...head) !== '%PDF-') throw new Error('not a PDF');
      return { kind: 'pdf', buffer, url: finalUrl, route: route.name };
    }
    const text = await res.text();
    if (!text.trim()) throw new Error('empty response');
    if (/^text\/(?:plain|markdown)/i.test(type)) return { kind: 'text', text, url: finalUrl, route: route.name };
    return { kind: 'html', html: text, url: finalUrl, route: route.name };
  } catch (err) {
    if (ctrl.signal.aborted && !outer?.aborted) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s`);
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

/** Fetch one URL: direct, then the proxies. Throws FetchPageError listing every attempt. */
export async function fetchOne(target: string, opts: FetchPageOptions = {}): Promise<FetchedPage> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const routes = [DIRECT_ROUTE, ...(opts.proxies ?? DEFAULT_PROXIES)];
  const attempts: FetchAttempt[] = [];
  for (const route of routes) {
    if (opts.signal?.aborted) break;
    opts.onStatus?.(route.build ? `Fetching ${hostOf(target)} via ${route.name}…` : `Fetching ${hostOf(target)}…`);
    try {
      return await attempt(target, route, fetchImpl, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.signal);
    } catch (err) {
      attempts.push({ url: target, route: route.name, error: err instanceof Error ? err.message : String(err) });
      // A 404 from the site itself won't improve through a proxy
      if (!route.build && /^HTTP 404$/.test(attempts[attempts.length - 1].error)) break;
    }
  }
  throw new FetchPageError(`Couldn't fetch ${hostOf(target)}`, attempts);
}

/**
 * Fetch a page the user asked for. arXiv abs/pdf links read the HTML version first and
 * fall back to the PDF; anything else is fetched as given.
 */
export async function fetchPage(url: string, opts: FetchPageOptions = {}): Promise<FetchedPage> {
  const attempts: FetchAttempt[] = [];
  for (const candidate of arxivCandidates(url)) {
    try {
      return await fetchOne(candidate, opts);
    } catch (err) {
      if (err instanceof FetchPageError) attempts.push(...err.attempts);
      else throw err;
      if (opts.signal?.aborted) break;
    }
  }
  throw new FetchPageError(`Couldn't fetch ${hostOf(url)}`, attempts);
}

/**
 * Add `<base href>` so relative links and images resolve against the page's own URL
 * (DOMParser documents otherwise resolve against the reader's origin).
 */
export function withBaseHref(html: string, url: string): string {
  if (/<base\s[^>]*href=/i.test(html)) return html;
  const tag = `<base href="${url.replace(/"/g, '&quot;')}">`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  return `${tag}${html}`;
}
