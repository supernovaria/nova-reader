import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findBackSections } from '../src/engine/sections';
import { documentFromHtml } from '../src/web/app/open-input';
import { arxivCandidates, parseArxivUrl } from '../src/web/fetch/arxiv';
import { asFetchableUrl, fetchPage, FetchPageError, isPrivateHost } from '../src/web/fetch/fetch-url';
import { absolutizeUrls, ingestHtml, takeBaseHref } from '../src/ingestion/html-ingestor';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures', name), 'utf8');

function res(body: BodyInit, init: { status?: number; type?: string; url?: string } = {}): Response {
  const r = new Response(body, { status: init.status ?? 200, headers: { 'content-type': init.type ?? 'text/html; charset=utf-8' } });
  if (init.url) Object.defineProperty(r, 'url', { value: init.url });
  return r;
}

describe('asFetchableUrl', () => {
  it('accepts links on their own and rejects text', () => {
    expect(asFetchableUrl(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1');
    expect(asFetchableUrl('arxiv.org/abs/2407.04622')).toBe('https://arxiv.org/abs/2407.04622');
    expect(asFetchableUrl('www.example.org')).toBe('https://www.example.org/');
    expect(asFetchableUrl('Read https://example.com now')).toBeNull();
    expect(asFetchableUrl('# Heading\n\ntext')).toBeNull();
    expect(asFetchableUrl('hello')).toBeNull();
    expect(asFetchableUrl('javascript:alert(1)')).toBeNull();
    expect(asFetchableUrl('e.g.')).toBeNull();
  });
});

describe('arXiv links', () => {
  it('parses abs / pdf / html links with and without versions', () => {
    expect(parseArxivUrl('https://arxiv.org/abs/2407.04622')).toEqual({ id: '2407.04622', kind: 'abs' });
    expect(parseArxivUrl('https://arxiv.org/pdf/2407.04622v2.pdf')).toEqual({ id: '2407.04622v2', kind: 'pdf' });
    expect(parseArxivUrl('https://www.arxiv.org/html/2407.04622v1/')).toEqual({ id: '2407.04622v1', kind: 'html' });
    expect(parseArxivUrl('https://arxiv.org/abs/hep-th/9901001')).toEqual({ id: 'hep-th/9901001', kind: 'abs' });
    expect(parseArxivUrl('https://arxiv.org/list/cs.AI/recent')).toBeNull();
    expect(parseArxivUrl('https://example.com/abs/2407.04622')).toBeNull();
  });

  it('tries the HTML version, then the PDF', () => {
    expect(arxivCandidates('https://arxiv.org/abs/2407.04622')).toEqual([
      'https://arxiv.org/html/2407.04622',
      'https://arxiv.org/pdf/2407.04622',
    ]);
    expect(arxivCandidates('https://example.com/post')).toEqual(['https://example.com/post']);
  });
});

describe('fetchPage', () => {
  it('uses the direct fetch when it works, with no credentials or referrer', async () => {
    const fetchImpl = vi.fn(async () => res('<html><body><p>hi</p></body></html>', { url: 'https://example.com/final' }));
    const page = await fetchPage('https://example.com/post', { fetchImpl });
    expect(page).toMatchObject({ kind: 'html', route: 'direct', url: 'https://example.com/final' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.com/post');
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(init.headers).toBeUndefined();
  });

  it('falls back to the proxies in order, sending only the target URL', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith('https://blog.example/')) throw new TypeError('Failed to fetch');
      if (url.startsWith('https://api.allorigins.win/')) return res('bad gateway', { status: 502 });
      return res('<html><body><p>proxied</p></body></html>');
    });
    const page = await fetchPage('https://blog.example/post?id=1', { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(page.route).toBe('corsproxy.io');
    // Relative links resolve against the target, not the proxy
    expect(page.url).toBe('https://blog.example/post?id=1');
    expect(calls).toEqual([
      'https://blog.example/post?id=1',
      'https://api.allorigins.win/raw?url=https%3A%2F%2Fblog.example%2Fpost%3Fid%3D1',
      'https://corsproxy.io/?url=https%3A%2F%2Fblog.example%2Fpost%3Fid%3D1',
    ]);
  });

  it('reports every attempt when all routes fail', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await fetchPage('https://blocked.example/a', { fetchImpl: fetchImpl as unknown as typeof fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchPageError);
    expect((err as FetchPageError).attempts.map((a) => a.route)).toEqual(['direct', 'allorigins', 'corsproxy.io']);
  });

  it('times out a hanging route and moves on', async () => {
    const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith('https://slow.example/')) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      }
      return Promise.resolve(res('<p>ok</p>'));
    });
    const page = await fetchPage('https://slow.example/', { fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 20 });
    expect(page.route).toBe('allorigins');
  });

  it.each([401, 403, 404, 500])('does not proxy after the site itself answered HTTP %i', async (status) => {
    const fetchImpl = vi.fn(async () => res('no', { status }));
    const err = await fetchPage('https://site.example/a', { fetchImpl: fetchImpl as unknown as typeof fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchPageError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((err as FetchPageError).attempts).toEqual([{ url: 'https://site.example/a', route: 'direct', error: `HTTP ${status}` }]);
  });

  it.each([
    'http://localhost:8080/x',
    'http://foo.localhost/x',
    'http://127.0.0.1/x',
    'http://0x7f.1/x',
    'http://10.0.0.5/x',
    'http://[::1]/x',
    'http://intranet/x',
    'http://printer.local/x',
    'http://wiki.corp.internal/x',
    'http://router.home.arpa/',
  ])('never sends the private host %s to a proxy', async (url) => {
    expect(isPrivateHost(url)).toBe(true);
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchPage(url, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toBeInstanceOf(FetchPageError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(url);
  });

  it('treats public hosts as public', () => {
    for (const u of ['https://example.com/', 'https://arxiv.org/abs/1', 'https://a.b.co.uk/x']) expect(isPrivateHost(u)).toBe(false);
  });

  it('reads arXiv abs links from the HTML version and falls back to the PDF', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url);
      if (url === 'https://arxiv.org/html/2401.00001') return res('Not found', { status: 404 });
      if (url === 'https://arxiv.org/pdf/2401.00001') return res(new TextEncoder().encode('%PDF-1.7 ...'), { type: 'application/pdf' });
      throw new Error(`unexpected ${url}`);
    });
    const page = await fetchPage('https://arxiv.org/abs/2401.00001', { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(page.kind).toBe('pdf');
    // A 404 from the site is not retried through the proxies
    expect(seen).toEqual(['https://arxiv.org/html/2401.00001', 'https://arxiv.org/pdf/2401.00001']);

    const html = vi.fn(async () => res('<html><body><p>paper</p></body></html>'));
    const ok = await fetchPage('https://arxiv.org/pdf/2407.04622', { fetchImpl: html });
    expect(ok).toMatchObject({ kind: 'html', url: 'https://arxiv.org/html/2407.04622' });
  });

  it('resolves relative URLs against the page (or its own <base>) without leaving a <base> to parse', () => {
    expect(takeBaseHref('<head><base href="/sub/"><title>x</title></head>')).toEqual({ html: '<head><title>x</title></head>', baseHref: '/sub/' });
    expect(takeBaseHref('<p>no base</p>')).toEqual({ html: '<p>no base</p>' });
    const doc = new DOMParser().parseFromString(
      '<a href="b.html">b</a><a href="#fn1">1</a><img src="i.png" srcset="i-2x.png 2x, /i-3x.png 3x"><a href="mailto:x@y.z">m</a>',
      'text/html',
    );
    absolutizeUrls(doc, 'https://a.example/p/page');
    expect([...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://a.example/p/b.html', '#fn1', 'mailto:x@y.z']);
    expect(doc.querySelector('img')!.getAttribute('src')).toBe('https://a.example/p/i.png');
    expect(doc.querySelector('img')!.getAttribute('srcset')).toBe('https://a.example/p/i-2x.png 2x, https://a.example/i-3x.png 3x');

    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const res = ingestHtml(
      `<html><head><base href="/docs/"><title>T</title></head><body><article><h1>T</h1><p>${words} <a href="next.html">next</a></p><figure><img src="fig.png" alt="f"><figcaption>Figure 1</figcaption></figure><p>${words}</p></article></body></html>`,
      { url: 'https://site.example/a/b' },
    );
    const json = JSON.stringify(res);
    expect(json).toContain('https://site.example/docs/next.html');
    expect(json).toContain('https://site.example/docs/fig.png');
  });
});

describe('fetched HTML fixtures', () => {
  it('arXiv HTML: title, main text, images against the page URL, back matter found', () => {
    const doc = documentFromHtml(fixture('arxiv-2407.04622.html'), 'https://arxiv.org/html/2407.04622');
    expect(doc.meta.title).toMatch(/scalable oversight/i);
    expect(doc.meta.url).toBe('https://arxiv.org/html/2407.04622');
    expect(doc.tokens.length).toBeGreaterThan(1500);
    const kinds = findBackSections(doc).map((s) => s.kind);
    expect(kinds).toContain('references');
    expect(kinds).toContain('appendix');
    const figures = doc.blocks.flatMap((b) => (b.type === 'figure' ? [b.src] : []));
    expect(figures.length).toBeGreaterThan(0);
    for (const src of figures) expect(src).toMatch(/^https:\/\/arxiv\.org\/html\/2407\.04622v2\//);
  });

  it('blog HTML: title and text, without the site navigation', () => {
    const doc = documentFromHtml(fixture('blog-greatwork.html'), 'https://paulgraham.com/greatwork.html');
    expect(doc.meta.title).toBe('How to Do Great Work');
    const text = doc.tokens.map((t) => t.display).join(' ');
    expect(text).toContain('excited curiosity');
    expect(doc.tokens.length).toBeGreaterThan(400);
  });
});

describe('saved pages opened as files', () => {
  it('drops figures that cannot load and keeps link targets on the same blocks', async () => {
    const { dropUnreachableFigures } = await import('../src/web/app/open-input');
    const raw = {
      meta: { sourceType: 'paste' as const, title: 't' },
      footnotes: {},
      blocks: [
        { type: 'paragraph', inlines: [] },
        { type: 'figure', src: '2407.04622v2/figures/fig1.png', alt: '' },
        { type: 'figure', src: 'https://app.example/nova-reader/x.png', alt: '' },
        { type: 'figure', src: 'https://cdn.example/ok.png', alt: '' },
        { type: 'paragraph', inlines: [] },
      ],
      anchors: { a: 0, b: 1, c: 3, d: 4 },
    } as unknown as Parameters<typeof dropUnreachableFigures>[0];
    dropUnreachableFigures(raw, 'https://app.example/nova-reader/index.html');
    expect(raw.blocks.map((b) => (b.type === 'figure' ? b.src : b.type))).toEqual(['paragraph', 'https://cdn.example/ok.png', 'paragraph']);
    expect(raw.anchors).toEqual({ a: 0, b: 1, c: 1, d: 2 });
  });
});
