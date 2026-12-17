/**
 * Nova Reader's own CORS proxy, a Cloudflare Worker.
 *
 *   GET /?url=<encoded http(s) URL>
 *
 * Answers only the reader's origins (403 otherwise), fetches the page with a plain browser
 * User-Agent and no cookies either way, follows at most 5 redirects itself (re-checking every
 * hop against the private-host rule), caps the body at 15 MB and the whole fetch at 12 s, and
 * passes on only HTML, plain text, Markdown, XHTML, PDF and EPUB. `X-Final-URL` names where the
 * redirects ended (the reader's base URL). Successes are cached at the edge for 10 minutes;
 * errors are never cached.
 */
import {
  CACHE_SECONDS,
  isAllowedContentType,
  isAllowedOrigin,
  MAX_BYTES,
  MAX_REDIRECTS,
  mediaType,
  targetProblem,
  TIMEOUT_MS,
  USER_AGENT,
} from './rules';

/** The parts of the Workers runtime this file uses (kept local so the repo's tsc needs no Workers types) */
interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}
interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface ProxyDeps {
  fetch: typeof fetch;
  cache?: EdgeCache | null;
  waitUntil?: (p: Promise<unknown>) => void;
}

class ProxyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function corsHeaders(origin: string): Headers {
  const h = new Headers();
  h.set('Access-Control-Allow-Origin', origin);
  h.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  h.set('Access-Control-Expose-Headers', 'X-Final-URL, Content-Type, Content-Length');
  h.set('Access-Control-Max-Age', '86400');
  h.set('Vary', 'Origin');
  return h;
}

function errorResponse(status: number, message: string, origin: string | null): Response {
  const h = origin ? corsHeaders(origin) : new Headers({ Vary: 'Origin' });
  h.set('Content-Type', 'text/plain; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  h.set('X-Content-Type-Options', 'nosniff');
  return new Response(message, { status, headers: h });
}

/** Read a body up to MAX_BYTES; throws 413 past it */
async function readCapped(res: Response, signal: AbortSignal): Promise<ArrayBuffer> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_BYTES) throw new ProxyError(413, `response larger than ${MAX_BYTES / 1024 / 1024} MB`);
  if (!res.body) return new ArrayBuffer(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (signal.aborted) throw new ProxyError(504, 'upstream timed out');
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new ProxyError(413, `response larger than ${MAX_BYTES / 1024 / 1024} MB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out.buffer;
}

/** Fetch `target`, following redirects by hand; returns the final response and its URL */
async function fetchFollowing(target: string, deps: ProxyDeps, signal: AbortSignal): Promise<{ res: Response; url: string }> {
  let url = target;
  for (let hop = 0; ; hop++) {
    const problem = targetProblem(url);
    if (problem) throw new ProxyError(hop ? 403 : 400, hop ? `redirect refused: ${problem}` : problem);
    let res: Response;
    try {
      res = await deps.fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/pdf,application/epub+zip,text/markdown,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
    } catch (err) {
      if (signal.aborted) throw new ProxyError(504, 'upstream timed out');
      throw new ProxyError(502, `upstream unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
      await res.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new ProxyError(508, 'too many redirects');
      try {
        url = new URL(res.headers.get('location')!, url).href;
      } catch {
        throw new ProxyError(502, 'bad redirect');
      }
      continue;
    }
    return { res, url };
  }
}

/** One proxied fetch, without CORS headers (those depend on the caller and are added per request) */
async function proxied(target: string, deps: ProxyDeps): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const { res, url } = await fetchFollowing(target, deps, ctrl.signal);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ProxyError(res.status >= 400 && res.status < 600 ? res.status : 502, `upstream HTTP ${res.status}`);
    }
    const type = res.headers.get('content-type');
    if (!isAllowedContentType(type, url)) {
      await res.body?.cancel().catch(() => {});
      throw new ProxyError(415, `content type not allowed: ${mediaType(type) || 'none'}`);
    }
    const body = await readCapped(res, ctrl.signal);
    const h = new Headers();
    h.set('Content-Type', type || (/\.epub$/i.test(new URL(url).pathname) ? 'application/epub+zip' : 'application/pdf'));
    h.set('X-Final-URL', url);
    h.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
    h.set('X-Content-Type-Options', 'nosniff');
    return new Response(body, { status: 200, headers: h });
  } finally {
    clearTimeout(timer);
  }
}

export async function handle(request: Request, deps: ProxyDeps): Promise<Response> {
  const origin = request.headers.get('origin');
  if (!isAllowedOrigin(origin)) return errorResponse(403, 'origin not allowed', null);
  if (request.method === 'OPTIONS') {
    const h = corsHeaders(origin!);
    h.set('Cache-Control', 'no-store');
    return new Response(null, { status: 204, headers: h });
  }
  if (request.method !== 'GET') {
    const r = errorResponse(405, 'only GET', origin);
    r.headers.set('Allow', 'GET, OPTIONS');
    return r;
  }
  const target = new URL(request.url).searchParams.get('url');
  const problem = targetProblem(target);
  if (problem) return errorResponse(400, problem, origin);
  const normalized = new URL(target!).href;

  // Cache key: the target alone (the CORS headers are added per caller)
  const cacheKey = new Request(`https://nova-proxy.cache/?url=${encodeURIComponent(normalized)}`);
  let res = deps.cache ? await deps.cache.match(cacheKey).catch(() => undefined) : undefined;
  if (!res) {
    try {
      res = await proxied(normalized, deps);
    } catch (err) {
      if (err instanceof ProxyError) return errorResponse(err.status, err.message, origin);
      return errorResponse(502, 'proxy error', origin);
    }
    if (deps.cache) {
      const put = deps.cache.put(cacheKey, res.clone()).catch(() => {});
      if (deps.waitUntil) deps.waitUntil(put);
    }
  }
  const h = new Headers(res.headers);
  corsHeaders(origin!).forEach((v, k) => h.set(k, v));
  return new Response(res.body, { status: 200, headers: h });
}

export default {
  async fetch(request: Request, _env: unknown, ctx: Ctx): Promise<Response> {
    const cache = (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches?.default ?? null;
    return handle(request, { fetch: (input, init) => fetch(input, init), cache, waitUntil: (p) => ctx.waitUntil(p) });
  },
};
