/** The web reader's own proxy route (proxy/, URL from NOVA_PROXY_URL at build time) */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROXIES, fetchPage, OWN_PROXY_URL, ownProxyRoute, proxiesFor, PUBLIC_PROXIES } from '../src/web/fetch/fetch-url';

function res(body: BodyInit, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}

describe('own proxy', () => {
  it('is off when not configured', () => {
    expect(OWN_PROXY_URL).toBe('');
    expect(DEFAULT_PROXIES).toBe(PUBLIC_PROXIES);
    expect(ownProxyRoute('')).toBeNull();
    expect(ownProxyRoute('  ')).toBeNull();
    expect(ownProxyRoute('not a url')).toBeNull();
    expect(ownProxyRoute('javascript:alert(1)')).toBeNull();
  });

  it('comes first, before the public proxies', () => {
    expect(proxiesFor('https://nova-reader-proxy.someone.workers.dev').map((r) => r.name)).toEqual(['nova proxy', 'allorigins', 'corsproxy.io']);
  });

  it('builds <base>?url=<target> with or without a trailing slash', () => {
    const t = 'https://blog.example/post?id=1&x=2';
    expect(ownProxyRoute('https://p.workers.dev')!.build!(t)).toBe('https://p.workers.dev/?url=https%3A%2F%2Fblog.example%2Fpost%3Fid%3D1%26x%3D2');
    expect(ownProxyRoute('http://127.0.0.1:8787/')!.build!(t)).toBe('http://127.0.0.1:8787/?url=https%3A%2F%2Fblog.example%2Fpost%3Fid%3D1%26x%3D2');
  });

  it('uses X-Final-URL as the base URL from our proxy only', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.startsWith('https://short.example/')) throw new TypeError('Failed to fetch');
      return res('<p>proxied</p>', { 'x-final-url': 'https://blog.example/final' });
    });
    const page = await fetchPage('https://short.example/a', { fetchImpl: fetchImpl as unknown as typeof fetch, proxies: proxiesFor('https://p.workers.dev') });
    expect(page).toMatchObject({ route: 'nova proxy', url: 'https://blog.example/final' });

    // A public proxy's header is not trusted
    const pub = await fetchPage('https://short.example/a', { fetchImpl: fetchImpl as unknown as typeof fetch, proxies: PUBLIC_PROXIES });
    expect(pub).toMatchObject({ route: 'allorigins', url: 'https://short.example/a' });
  });

  it('ignores a non-http X-Final-URL and falls back to the target', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.startsWith('https://short.example/')) throw new TypeError('Failed to fetch');
      return res('<p>x</p>', { 'x-final-url': 'javascript:alert(1)' });
    });
    const page = await fetchPage('https://short.example/a', { fetchImpl: fetchImpl as unknown as typeof fetch, proxies: proxiesFor('https://p.workers.dev') });
    expect(page.url).toBe('https://short.example/a');
  });

  it('moves on to the public proxies when ours fails', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      if (!url.startsWith('https://corsproxy.io/')) throw new TypeError('Failed to fetch');
      return res('<p>ok</p>');
    });
    const page = await fetchPage('https://blog.example/', { fetchImpl: fetchImpl as unknown as typeof fetch, proxies: proxiesFor('https://p.workers.dev') });
    expect(page.route).toBe('corsproxy.io');
    expect(calls.map((c) => new URL(c).host)).toEqual(['blog.example', 'p.workers.dev', 'api.allorigins.win', 'corsproxy.io']);
  });

  it('never sends a private host to our proxy either', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchPage('http://printer.local/', { fetchImpl: fetchImpl as unknown as typeof fetch, proxies: proxiesFor('https://p.workers.dev') })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
