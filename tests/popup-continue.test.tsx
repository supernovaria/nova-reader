import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { pickContinueSession, readerDocIdFromUrl, sessionPercent } from '../src/entrypoints/popup-continue-pick';
import { loadPopupContinue, MISSING_DOC_REASON, PopupContinueCard } from '../src/entrypoints/popup-continue';
import { NO_URL_REASON, parsePlaceHash, PRIVATE_URL_REASON, resolvePlace } from '../src/shared/continue-link';
import type { NovaDocument, ReadingSession } from '../src/shared/types';

const BASE = 'https://reader.nova-projects.cc/';
const EXT = 'chrome-extension://abcdefgh';

function docFrom(url: string | null): NovaDocument {
  const filler = Array.from({ length: 12 }, (_, i) => `Filler sentence number ${i} keeps the text long enough.`).join(' ');
  const html = `<!doctype html><html><head><title>Paper</title></head><body><article>
    <h1>Paper</h1><h2>Method</h2>
    <p>${filler}</p>
    <p>An attention function can be described as mapping a query and a set of key-value pairs to an output.</p>
    <p>${filler}</p>
  </article></body></html>`;
  return assembleDocument(ingestHtml(html, { url: url ?? undefined, title: 'Paper', sourceType: url ? 'webpage' : 'paste' }));
}

function session(over: Partial<ReadingSession> = {}): ReadingSession {
  return { docId: 'd1', url: 'https://example.com/paper', title: 'Paper', tokenIndex: 0, totalTokens: 100, mode: 'prose', updatedAt: 1, ...over };
}

describe('popup continue: which session', () => {
  const recent = [session({ docId: 'last', title: 'Last read' }), session({ docId: 'older' })];
  const byId: Record<string, ReadingSession> = { tabdoc: session({ docId: 'tabdoc' }) };
  const byUrl: Record<string, ReadingSession> = { 'https://arxiv.org/html/1': session({ docId: 'overlay' }) };
  const pick = (tabUrl?: string, rec = recent) =>
    pickContinueSession({
      tabUrl,
      extensionOrigin: EXT,
      recent: rec,
      getSession: async (id) => byId[id],
      getSessionByUrl: async (u) => byUrl[u],
    });

  it('reads the reader page id only from this extension', () => {
    expect(readerDocIdFromUrl(`${EXT}/dist/reader.html?doc=abc&surface=tab`, EXT)).toBe('abc');
    expect(readerDocIdFromUrl(`${EXT}/dist/sidepanel.html?doc=abc`, EXT)).toBe('abc');
    expect(readerDocIdFromUrl('chrome-extension://other/dist/reader.html?doc=abc', EXT)).toBeNull();
    expect(readerDocIdFromUrl(`${EXT}/dist/popup.html?doc=abc`, EXT)).toBeNull();
    expect(readerDocIdFromUrl('not a url', EXT)).toBeNull();
  });

  it('prefers the document in the active tab: a reader tab, then a page with the overlay', async () => {
    expect(await pick(`${EXT}/dist/reader.html?doc=tabdoc`)).toMatchObject({ source: 'active-tab', session: { docId: 'tabdoc' } });
    expect(await pick('https://arxiv.org/html/1')).toMatchObject({ source: 'active-tab', session: { docId: 'overlay' } });
  });

  it('falls back to the most recent session, or nothing', async () => {
    expect(await pick('https://news.example.org/')).toMatchObject({ source: 'recent', session: { docId: 'last' } });
    expect(await pick('chrome://extensions')).toMatchObject({ source: 'recent', session: { docId: 'last' } });
    expect(await pick(undefined)).toMatchObject({ source: 'recent' });
    expect(await pick('https://news.example.org/', [])).toBeNull();
  });

  it('a failing lookup falls back too', async () => {
    const res = await pickContinueSession({
      tabUrl: 'https://arxiv.org/html/1',
      extensionOrigin: EXT,
      recent,
      getSession: async () => undefined,
      getSessionByUrl: async () => {
        throw new Error('db');
      },
    });
    expect(res).toMatchObject({ source: 'recent', session: { docId: 'last' } });
  });

  it('percent of the stored place', () => {
    expect(sessionPercent(session({ tokenIndex: 34, totalTokens: 100 }))).toBe(34);
    expect(sessionPercent(session({ tokenIndex: 500, totalTokens: 100 }))).toBe(99);
    expect(sessionPercent(session({ totalTokens: 0 }))).toBe(0);
  });
});

describe('popup continue: the link from a stored session', () => {
  it('builds the link at the session place, with section and percent', async () => {
    const doc = docFrom('https://example.com/paper?utm_source=x&id=7');
    const idx = doc.tokens.findIndex((t) => t.raw === 'mapping');
    const getDocument = vi.fn(async () => doc);
    const view = await loadPopupContinue(session({ docId: doc.id, url: doc.meta.url, tokenIndex: idx, totalTokens: doc.tokens.length }), { getDocument, webBase: BASE });
    expect(getDocument).toHaveBeenCalledWith(doc.id);
    if (view.off !== null) throw new Error(view.off);
    const pct = Math.round((idx / doc.tokens.length) * 100);
    expect(view.label).toBe(`Method · ${pct} %`);
    expect(view.quote).toContain('mapping a query');
    const u = new URL(view.link.href);
    expect(u.searchParams.get('url')).toBe('https://example.com/paper?id=7');
    const place = parsePlaceHash(u.hash)!;
    expect(place.q).toEqual(['mapping', 'a', 'query', 'and', 'a', 'set']);
    expect(resolvePlace(doc, place)).toMatchObject({ token: idx, how: 'exact' });
    expect(view.qr.d.length).toBeGreaterThan(100);
  });

  it('no address: disabled without loading the document', async () => {
    const getDocument = vi.fn(async () => undefined);
    const view = await loadPopupContinue(session({ url: undefined }), { getDocument });
    expect(view).toMatchObject({ off: NO_URL_REASON, short: 'No web address' });
    expect(getDocument).not.toHaveBeenCalled();
  });

  it('a private address: disabled', async () => {
    const view = await loadPopupContinue(session({ url: 'http://192.168.1.20/a' }), { getDocument: async () => undefined });
    expect(view).toMatchObject({ off: PRIVATE_URL_REASON, short: 'Private address' });
  });

  it('a document that is no longer saved', async () => {
    const view = await loadPopupContinue(session(), { getDocument: async () => undefined });
    expect(view).toMatchObject({ off: MISSING_DOC_REASON });
  });
});

describe('popup continue: the card', () => {
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    if (host) {
      render(null, host);
      host.remove();
      host = null;
    }
  });

  it('shows the QR and place; Back, close and Escape return to the tab', async () => {
    const doc = docFrom('https://example.com/paper');
    const view = await loadPopupContinue(session({ docId: doc.id, url: doc.meta.url, tokenIndex: 40, totalTokens: doc.tokens.length }), {
      getDocument: async () => doc,
      webBase: BASE,
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    const onBack = vi.fn();
    act(() => render(<PopupContinueCard view={view} onBack={onBack} />, host!));
    expect(host.querySelector('.nova-continue-qr svg path')).not.toBeNull();
    expect(host.querySelector('.nova-continue-at-place')?.textContent).toMatch(/^Method · \d+ %$/);
    expect(host.querySelector('.nova-popup-continue-title')?.textContent).toBe('Paper');
    expect(document.activeElement?.classList.contains('nova-continue-copy')).toBe(true);
    (host.querySelector('.nova-popup-back') as HTMLButtonElement).click();
    (host.querySelector('.nova-continue-close') as HTMLButtonElement).click();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onBack).toHaveBeenCalledTimes(3);
  });

  it('says why when a phone cannot open it, and Loading before the view', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    act(() => render(<PopupContinueCard view={{ off: NO_URL_REASON, short: 'No web address', title: 'Clipboard paste' }} onBack={() => undefined} />, host!));
    expect(host.querySelector('.nova-continue-off')?.textContent).toContain(NO_URL_REASON);
    expect(host.querySelector('.nova-continue-qr')).toBeNull();
    act(() => render(<PopupContinueCard view={null} onBack={() => undefined} />, host!));
    expect(host.textContent).toContain('Loading');
  });
});
