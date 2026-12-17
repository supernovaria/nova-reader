/**
 * Fetching a web page for the web reader (the extension never fetches: it captures the
 * live DOM). Direct fetch first, then each CORS proxy in turn, every attempt with its own
 * timeout. Privacy: a proxy only ever receives the target URL; requests carry no
 * credentials, no referrer and no custom headers. Proxies are tried only when the direct
 * fetch failed at the network level (CORS, offline, DNS) or timed out: an HTTP answer from
 * the site itself (401, 403, 404, …) is final. Private hosts (localhost, IP literals,
 * single-label names, `.local` / `.internal`) are never sent to a proxy.
 *
 * The proxy list: Nova Reader's own proxy (a Cloudflare Worker in proxy/, its URL baked in at
 * build time from the NOVA_PROXY_URL environment variable) first, then the public ones.
 */
import { arxivCandidates } from './arxiv';

export interface FetchRoute {
  name: string;
  /** The request URL for `target`; null means fetch the target itself */
  build: ((target: string) => string) | null;
  /** The route names the final URL after redirects in an `X-Final-URL` header (our own proxy) */
  finalUrlHeader?: boolean;
}

export const DIRECT_ROUTE: FetchRoute = { name: 'direct', build: null };

/** Public CORS proxies, tried in order after the direct fetch (and our own proxy) */
export const PUBLIC_PROXIES: readonly FetchRoute[] = [
  { name: 'allorigins', build: (t) => `https://api.allorigins.win/raw?url=${encodeURIComponent(t)}` },
  { name: 'corsproxy.io', build: (t) => `https://corsproxy.io/?url=${encodeURIComponent(t)}` },
];

/** Our own proxy at `base` (`<base>?url=<target>`), or null when `base` is empty or not an http(s) URL */
export function ownProxyRoute(base: string | undefined | null): FetchRoute | null {
  const s = (base ?? '').trim();
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return {
    name: 'nova proxy',
    finalUrlHeader: true,
    build: (t) => {
      const req = new URL(u.href);
      req.searchParams.set('url', t);
      return req.href;
    },
  };
}

/** The proxy list for `ownProxyUrl`: our own first (when set), then the public ones */
export function proxiesFor(ownProxyUrl: string | undefined | null): readonly FetchRoute[] {
  const own = ownProxyRoute(ownProxyUrl);
  return own ? [own, ...PUBLIC_PROXIES] : PUBLIC_PROXIES;
}

/** Set by the web build from the NOVA_PROXY_URL environment variable; empty when not configured */
declare const __NOVA_PROXY_URL__: string | undefined;
export const OWN_PROXY_URL: string = typeof __NOVA_PROXY_URL__ === 'string' ? __NOVA_PROXY_URL__ : '';

export const DEFAULT_PROXIES: readonly FetchRoute[] = proxiesFor(OWN_PROXY_URL);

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

/** An error from one route; `network` covers CORS refusals, DNS and offline (fetch rejects alike). */
class RouteError extends Error {
  constructor(
    message: string,
    readonly kind: 'network' | 'timeout' | 'http' | 'content' | 'aborted',
  ) {
    super(message);
  }
}

/**
 * True for hosts a public proxy must never see: localhost, IP literals (v4 / v6), single-label
 * names (intranet), and the private-use suffixes `.local`, `.internal`, `.localhost`, `.home.arpa`.
 */
export function isPrivateHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return true;
  }
  if (!host || host === 'localhost') return true;
  if (host.startsWith('[') || host.includes(':')) return true; // IPv6 literal
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true; // IPv4 literal (the URL parser normalises 0x7f.1 etc.)
  if (!host.includes('.')) return true;
  return /\.(?:local|internal|localhost|home\.arpa)$/.test(host);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** An http(s) URL from a response header, or null */
function headerUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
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
    if (!res.ok) throw new RouteError(`HTTP ${res.status}`, 'http');
    // Base for relative links: where a direct fetch ended up; through our proxy, its X-Final-URL;
    // through a public proxy, the target
    const finalUrl = !route.build ? res.url || target : route.finalUrlHeader ? headerUrl(res.headers.get('x-final-url')) ?? target : target;
    const type = res.headers.get('content-type') ?? '';
    if (looksLikePdf(type, finalUrl)) {
      const buffer = await res.arrayBuffer();
      const head = new Uint8Array(buffer.slice(0, 5));
      if (String.fromCharCode(...head) !== '%PDF-') throw new RouteError('not a PDF', 'content');
      return { kind: 'pdf', buffer, url: finalUrl, route: route.name };
    }
    const text = await res.text();
    if (!text.trim()) throw new RouteError('empty response', 'content');
    if (/^text\/(?:plain|markdown)/i.test(type)) return { kind: 'text', text, url: finalUrl, route: route.name };
    return { kind: 'html', html: text, url: finalUrl, route: route.name };
  } catch (err) {
    if (err instanceof RouteError) throw err;
    if (outer?.aborted) throw new RouteError('aborted', 'aborted');
    if (ctrl.signal.aborted) throw new RouteError(`timed out after ${Math.round(timeoutMs / 1000)} s`, 'timeout');
    // fetch() rejects (TypeError) for CORS refusals, DNS failures and offline alike
    throw new RouteError(err instanceof Error ? err.message : String(err), 'network');
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

/**
 * Fetch one URL: direct, then the proxies (only after a network failure or timeout, and never for
 * a private host). Throws FetchPageError listing every attempt.
 */
export async function fetchOne(target: string, opts: FetchPageOptions = {}): Promise<FetchedPage> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const proxies = isPrivateHost(target) ? [] : (opts.proxies ?? DEFAULT_PROXIES);
  const routes = [DIRECT_ROUTE, ...proxies];
  const attempts: FetchAttempt[] = [];
  for (const route of routes) {
    if (opts.signal?.aborted) break;
    opts.onStatus?.(route.build ? `Fetching ${hostOf(target)} via ${route.name}…` : `Fetching ${hostOf(target)}…`);
    try {
      return await attempt(target, route, fetchImpl, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.signal);
    } catch (err) {
      attempts.push({ url: target, route: route.name, error: err instanceof Error ? err.message : String(err) });
      // The site answered (401/403/404, not a PDF, empty): a proxy would only leak the URL
      const kind = err instanceof RouteError ? err.kind : 'network';
      if (!route.build && kind !== 'network' && kind !== 'timeout') break;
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
