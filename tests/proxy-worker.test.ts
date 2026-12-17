/** The Cloudflare Worker in proxy/: its pure rules and the handler with a fake upstream */
import { describe, expect, it, vi } from 'vitest';
import { handle } from '../proxy/src/index';
import { isAllowedContentType, isAllowedOrigin, MAX_BYTES, targetProblem } from '../proxy/src/rules';

const ORIGIN = 'https://supernovaria.github.io';

function req(target: string | null, init: { origin?: string | null; method?: string } = {}): Request {
  const url = target === null ? 'https://proxy.example/' : `https://proxy.example/?url=${encodeURIComponent(target)}`;
  const headers = new Headers();
  const origin = init.origin === undefined ? ORIGIN : init.origin;
  if (origin) headers.set('origin', origin);
  return new Request(url, { method: init.method ?? 'GET', headers });
}

function up(body: BodyInit | null, status = 200, headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }): Response {
  return new Response(body, { status, headers });
}

describe('proxy rules', () => {
  it('allows only the reader and local dev origins', () => {
    expect(isAllowedOrigin('https://supernovaria.github.io')).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isAllowedOrigin('http://localhost')).toBe(true);
    for (const o of [null, '', 'null', 'https://evil.example', 'https://supernovaria.github.io.evil.example', 'http://supernovaria.github.io',
      'https://localhost:5173', 'http://localhost.evil.example', 'http://127.0.0.1.nip.io:80', 'http://192.168.1.2:8080']) {
      expect(isAllowedOrigin(o)).toBe(false);
    }
  });

  it.each([
    'http://localhost/x',
    'http://foo.localhost/x',
    'http://127.0.0.1/x',
    'http://0x7f.1/x',
    'http://2130706433/x',
    'http://10.0.0.5/x',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/x',
    'http://[fe80::1]/x',
    'http://intranet/x',
    'http://printer.local/x',
    'http://wiki.corp.internal/x',
    'http://router.home.arpa/',
    'http://nas.lan/',
    'ftp://example.com/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pw@example.com/',
    'https://example.com:8443/',
    'not a url',
  ])('refuses %s', (url) => {
    expect(targetProblem(url)).not.toBeNull();
  });

  it('accepts public http(s) URLs', () => {
    for (const u of ['https://example.com/', 'http://arxiv.org/abs/1', 'https://a.b.co.uk/x?y=1#z', 'https://example.com:443/']) expect(targetProblem(u)).toBeNull();
  });

  it('passes only readable content types', () => {
    for (const t of ['text/html; charset=utf-8', 'TEXT/PLAIN', 'text/markdown', 'application/xhtml+xml', 'application/pdf', 'application/epub+zip']) {
      expect(isAllowedContentType(t)).toBe(true);
    }
    for (const t of ['image/png', 'application/json', 'application/javascript', 'video/mp4', 'application/zip']) expect(isAllowedContentType(t)).toBe(false);
    expect(isAllowedContentType('application/octet-stream', 'https://x.example/paper.pdf')).toBe(true);
    expect(isAllowedContentType(null, 'https://x.example/book.epub')).toBe(true);
    expect(isAllowedContentType('application/octet-stream', 'https://x.example/setup.exe')).toBe(false);
    expect(isAllowedContentType(null, 'https://x.example/')).toBe(false);
  });
});

describe('proxy handler', () => {
  it('fetches the target with a browser UA, no cookies, and answers with CORS + X-Final-URL', async () => {
    const fetchImpl = vi.fn(async () => {
      const r = up('<p>hi</p>');
      r.headers.set('set-cookie', 'session=1');
      return r;
    });
    const res = await handle(req('https://blog.example/post'), { fetch: fetchImpl as unknown as typeof fetch });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<p>hi</p>');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-expose-headers')).toMatch(/X-Final-URL/);
    expect(res.headers.get('x-final-url')).toBe('https://blog.example/post');
    expect(res.headers.get('cache-control')).toBe('public, max-age=600');
    expect(res.headers.get('set-cookie')).toBeNull();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://blog.example/post');
    const h = new Headers(init.headers);
    expect(h.get('user-agent')).toMatch(/^Mozilla\/5\.0/);
    expect(h.get('cookie')).toBeNull();
    expect(init.redirect).toBe('manual');
  });

  it('does not forward the caller’s cookies', async () => {
    const fetchImpl = vi.fn(async () => up('<p>x</p>'));
    const r = req('https://blog.example/');
    const withCookie = new Request(r.url, { headers: { origin: ORIGIN, cookie: 'a=b', authorization: 'Bearer x' } });
    await handle(withCookie, { fetch: fetchImpl as unknown as typeof fetch });
    const h = new Headers((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
    expect(h.get('cookie')).toBeNull();
    expect(h.get('authorization')).toBeNull();
  });

  it('refuses other origins with 403 and no CORS headers', async () => {
    const fetchImpl = vi.fn();
    for (const origin of ['https://evil.example', null]) {
      const res = await handle(req('https://blog.example/', { origin }), { fetch: fetchImpl as unknown as typeof fetch });
      expect(res.status).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('answers preflights and refuses other methods', async () => {
    const fetchImpl = vi.fn();
    const pre = await handle(req('https://blog.example/', { method: 'OPTIONS' }), { fetch: fetchImpl as unknown as typeof fetch });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const post = await handle(req('https://blog.example/', { method: 'POST' }), { fetch: fetchImpl as unknown as typeof fetch });
    expect(post.status).toBe(405);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses private targets and missing urls without fetching', async () => {
    const fetchImpl = vi.fn();
    for (const t of ['http://127.0.0.1/', 'http://localhost:8787/', null]) {
      const res = await handle(req(t), { fetch: fetchImpl as unknown as typeof fetch });
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('follows redirects itself and reports the final URL', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === 'https://short.example/a') return up(null, 301, { location: '/b' });
      if (url === 'https://short.example/b') return up(null, 302, { location: 'https://blog.example/final' });
      return up('<p>done</p>');
    });
    const res = await handle(req('https://short.example/a'), { fetch: fetchImpl as unknown as typeof fetch });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-final-url')).toBe('https://blog.example/final');
    expect(fetchImpl.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual([
      'https://short.example/a',
      'https://short.example/b',
      'https://blog.example/final',
    ]);
  });

  it('refuses a redirect to a private host', async () => {
    const fetchImpl = vi.fn(async () => up(null, 302, { location: 'http://169.254.169.254/latest/' }));
    const res = await handle(req('https://sneaky.example/'), { fetch: fetchImpl as unknown as typeof fetch });
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/redirect refused/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('stops after 5 redirects', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => up(null, 302, { location: `https://loop.example/${++n}` }));
    const res = await handle(req('https://loop.example/0'), { fetch: fetchImpl as unknown as typeof fetch });
    expect(res.status).toBe(508);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('refuses other content types and oversized bodies, uncached', async () => {
    const png = await handle(req('https://x.example/a.png'), { fetch: (async () => up('x', 200, { 'content-type': 'image/png' })) as unknown as typeof fetch });
    expect(png.status).toBe(415);
    expect(png.headers.get('cache-control')).toBe('no-store');
    const declared = await handle(req('https://x.example/big'), {
      fetch: (async () => up('x', 200, { 'content-type': 'text/html', 'content-length': String(MAX_BYTES + 1) })) as unknown as typeof fetch,
    });
    expect(declared.status).toBe(413);
    const big = new Uint8Array(MAX_BYTES + 10);
    const streamed = await handle(req('https://x.example/big2'), { fetch: (async () => up(big, 200, { 'content-type': 'text/plain' })) as unknown as typeof fetch });
    expect(streamed.status).toBe(413);
  });

  it('passes on upstream HTTP errors without caching them', async () => {
    const put = vi.fn(async () => {});
    const res = await handle(req('https://x.example/missing'), {
      fetch: (async () => up('nope', 404)) as unknown as typeof fetch,
      cache: { match: async () => undefined, put },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(put).not.toHaveBeenCalled();
  });

  it('caches successes and serves them to any allowed origin', async () => {
    const store = new Map<string, Response>();
    const cache = {
      match: async (r: Request) => store.get(r.url)?.clone(),
      put: async (r: Request, res: Response) => void store.set(r.url, res),
    };
    const fetchImpl = vi.fn(async () => up('<p>cached</p>'));
    const waits: Promise<unknown>[] = [];
    await handle(req('https://blog.example/c'), { fetch: fetchImpl as unknown as typeof fetch, cache, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const again = await handle(req('https://blog.example/c', { origin: 'http://localhost:4173' }), { fetch: fetchImpl as unknown as typeof fetch, cache });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await again.text()).toBe('<p>cached</p>');
    expect(again.headers.get('access-control-allow-origin')).toBe('http://localhost:4173');
    expect(again.headers.get('x-final-url')).toBe('https://blog.example/c');
  });
});
