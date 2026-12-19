import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { setPlatform } from '../src/platform';
import { noopPlatform } from '../src/platform/noop';
import type { Platform } from '../src/platform/types';
import { actionDef } from '../src/shared/actions';
import {
  buildContinueLink,
  cleanSourceUrl,
  continueAvailability,
  docWords,
  hashWithoutPlace,
  normalizeWord,
  NO_URL_REASON,
  parsePlaceHash,
  placeWords,
  PRIVATE_URL_REASON,
  resolvePlace,
  fallbackNotice,
} from '../src/shared/continue-link';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { BACK_LABELS, TokenFlag, type NovaDocument } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { CommandPalette } from '../src/ui/CommandPalette';
import { ContextMenu } from '../src/ui/ContextMenu';
import { ContinueCard, qrSvgPath } from '../src/ui/ContinueCard';
import { takeContinuePlace } from '../src/web/share';
import { landAtPlace } from '../src/web/app/ReaderView';
import { storageClient } from '../src/storage/storage-client';

const BASE = 'https://reader.nova-projects.cc/';

function docFrom(paragraphs: string[], url: string | null = 'https://example.com/paper?utm_source=x&id=7#sec2'): NovaDocument {
  const html = `<!doctype html><html><head><title>Paper</title></head><body><article>
    <h1>Paper</h1>
    <h2>Method</h2>
    ${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
  </article></body></html>`;
  return assembleDocument(ingestHtml(html, { url: url ?? undefined, title: 'Paper', sourceType: url ? 'webpage' : 'paste' }));
}

const FILLER = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `Filler ${tag} sentence number ${i} keeps the text long enough to measure.`).join(' ');

function tokenOf(doc: NovaDocument, raw: string, from = 0): number {
  const i = doc.tokens.findIndex((t, k) => k >= from && t.raw.replace(/[.,]$/, '') === raw);
  if (i < 0) throw new Error(`no token ${raw}`);
  return i;
}

describe('continue link: building', () => {
  it('normalises words: NFKC, lower case, edge punctuation', () => {
    expect(normalizeWord('“Attention,”')).toBe('attention');
    expect(normalizeWord('ﬁnd')).toBe('find');
    expect(normalizeWord('key-value')).toBe('key-value');
    expect(normalizeWord('(Fig.')).toBe('fig');
    expect(normalizeWord('—')).toBe('');
  });

  it('strips the fragment and tracking parameters from the source address', () => {
    expect(cleanSourceUrl('https://a.org/x?utm_source=t&UTM_medium=m&fbclid=1&gclid=2&id=7#frag')).toBe(
      'https://a.org/x?id=7',
    );
    expect(cleanSourceUrl('https://arxiv.org/html/1706.03762v7#S3')).toBe('https://arxiv.org/html/1706.03762v7');
  });

  it('builds <base>?url=…#at=…&q=… with six words from the current one', () => {
    const doc = docFrom([
      'An attention function can be described as mapping a query and a set of key-value pairs to an output.',
      FILLER(10, 'a'),
    ]);
    const idx = tokenOf(doc, 'mapping');
    const avail = continueAvailability(doc);
    expect(avail.ok).toBe(true);
    const link = buildContinueLink(BASE, avail.ok ? avail.url : '', doc, idx);
    const at = ((idx / doc.tokens.length) * 100).toFixed(1);
    expect(link.href).toBe(
      `${BASE}?url=${encodeURIComponent('https://example.com/paper?id=7')}#at=${at}&q=mapping+a+query+and+a+set`,
    );
    expect(link.place.w).toBe(0);
    expect(link.short).toBe(`reader.nova-projects.cc/?url=example.com/paper?id=7#at=${at}`);
  });

  it('skips formulas and citations and fills from before near the end (w)', () => {
    const doc = docFrom(['Some words come first here and then the very last three words.']);
    // Mark a word as a citation: it must not appear in q
    const cite = tokenOf(doc, 'here');
    doc.tokens[cite].flags |= TokenFlag.Citation;
    const lastThree = tokenOf(doc, 'last');
    const pw = placeWords(doc, lastThree);
    expect(pw.q).toEqual(['then', 'the', 'very', 'last', 'three', 'words']);
    expect(pw.w).toBe(3);
    const link = buildContinueLink(BASE, 'https://example.com/p', doc, lastThree);
    expect(link.href.endsWith('&w=3')).toBe(true);
    const near = placeWords(doc, tokenOf(doc, 'and'));
    expect(near.q).not.toContain('here');
  });
});

describe('continue link: when a phone cannot open it', () => {
  it('no address: pasted text and local files', () => {
    expect(continueAvailability(docFrom(['Plain pasted words.'], null))).toEqual({
      ok: false,
      kind: 'no-url',
      reason: NO_URL_REASON,
    });
  });

  it.each([
    'file:///C:/Users/me/paper.html',
    'http://localhost:8080/a',
    'http://192.168.1.20/a',
    'http://10.0.0.5/paper',
    'http://intranet/wiki/page',
    'https://printer.local/a',
  ])('unreachable: %s', (url) => {
    const res = continueAvailability({ meta: { url, title: 't', sourceType: 'webpage', createdAt: 0 } });
    expect(res).toMatchObject({ ok: false, kind: 'unreachable', reason: PRIVATE_URL_REASON });
  });

  it('public pages are fine', () => {
    expect(continueAvailability({ meta: { url: 'https://arxiv.org/abs/1', title: 't', sourceType: 'webpage', createdAt: 0 } })).toEqual({
      ok: true,
      url: 'https://arxiv.org/abs/1',
    });
  });
});

describe('continue link: the web reader finds the place', () => {
  const twice = 'The quick brown fox jumps over the lazy dog today.';
  const doc = docFrom([twice, FILLER(40, 'b'), twice, FILLER(40, 'c')]);
  const first = tokenOf(doc, 'quick');
  const second = tokenOf(doc, 'quick', first + 1);
  const q = ['quick', 'brown', 'fox', 'jumps', 'over', 'the'];
  const pct = (i: number) => (i / doc.tokens.length) * 100;

  it('exact: the occurrence nearest to at', () => {
    expect(resolvePlace(doc, { at: pct(first), q, w: 0 })).toMatchObject({ token: first, how: 'exact' });
    expect(resolvePlace(doc, { at: pct(second) + 1, q, w: 0 })).toMatchObject({ token: second, how: 'exact' });
    // w points at the current word inside q
    expect(resolvePlace(doc, { at: pct(second), q, w: 2 }).token).toBe(tokenOf(doc, 'fox', second));
  });

  it('close: 4 of 6 words in order, near at first', () => {
    const changed = ['quick', 'brown', 'cat', 'jumps', 'over', 'xyz'];
    const res = resolvePlace(doc, { at: pct(second), q: changed, w: 0 });
    expect(res.how).toBe('close');
    expect(res.token).toBe(second);
    // Far from at, it still finds a match anywhere in the text
    const anywhere = resolvePlace(doc, { at: 99, q: changed, w: 0 });
    expect(anywhere.how).toBe('close');
    expect([first, second]).toContain(anywhere.token);
  });

  it('fallback: 3 of 6 is not enough; the token at at %, snapped to its sentence start', () => {
    const res = resolvePlace(doc, { at: 50, q: ['quick', 'zzz', 'fox', 'yyy', 'www', 'vvv'], w: 0 });
    expect(res.how).toBe('fallback');
    const idx = Math.round(0.5 * doc.tokens.length);
    expect(res.token).toBe(doc.sentenceStarts[doc.tokens[idx].sentenceId]);
    expect(fallbackNotice({ at: 33.9, q: [], w: 0 })).toBe("Opened near 34 %; the exact line wasn't found.");
  });

  it('round trip: a link built on one extraction lands on the same word', () => {
    const idx = tokenOf(doc, 'jumps', second);
    const link = buildContinueLink(BASE, 'https://example.com/p', doc, idx);
    const place = parsePlaceHash(new URL(link.href).hash)!;
    expect(resolvePlace(doc, place)).toMatchObject({ token: idx, how: 'exact' });
    expect(docWords(doc).length).toBeGreaterThan(100);
  });
});

describe('continue link: web hash', () => {
  it('parses at, q and w, with or without doc=', () => {
    expect(parsePlaceHash('#at=33.9&q=mapping+a+query+and+a+set')).toEqual({
      at: 33.9,
      q: ['mapping', 'a', 'query', 'and', 'a', 'set'],
      w: 0,
    });
    expect(parsePlaceHash('#doc=abc&at=99.5&q=one+two+caf%C3%A9&w=2')).toEqual({ at: 99.5, q: ['one', 'two', 'café'], w: 2 });
    expect(parsePlaceHash('#doc=abc')).toBeNull();
    expect(parsePlaceHash('')).toBeNull();
  });

  it('drops the place keys and keeps #doc=', () => {
    expect(hashWithoutPlace('#at=1&q=a+b')).toBe('');
    expect(hashWithoutPlace('#doc=abc&at=1&q=a&w=1')).toBe('#doc=abc');
    expect(hashWithoutPlace('#doc=abc')).toBe('#doc=abc');
  });

  it('takeContinuePlace reads the hash and cleans the address bar', () => {
    const replaceState = vi.fn();
    const loc = { pathname: '/', search: '?url=https%3A%2F%2Fa.org%2Fp', hash: '#at=12.5&q=a+b+c' } as Location;
    const place = takeContinuePlace(loc, { state: null, replaceState } as unknown as History);
    expect(place).toEqual({ at: 12.5, q: ['a', 'b', 'c'], w: 0 });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?url=https%3A%2F%2Fa.org%2Fp');
  });
});

describe('continue on phone: palette, menu, card', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;

  beforeEach(async () => {
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn();
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', defaultMode: 'prose' });
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
  });

  afterEach(async () => {
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    setPlatform(null);
    await resetDbConnectionForTest();
  });

  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  it('is a rebindable action with no default key, extension only', () => {
    expect(actionDef('doc.continueOnPhone')).toMatchObject({ defaultKeys: [], platforms: ['extension'] });
    expect(BACK_LABELS.phone).toBe("Back to this phone's place");
  });

  it('palette: enabled with the place, disabled with the reason, absent without the handler', async () => {
    const doc = docFrom(['An attention function maps a query to an output.', FILLER(5, 'p')]);
    await engine.loadDocument(doc, 0);
    const open = vi.fn();
    render(<CommandPalette engine={engine} open onClose={() => undefined} onContinueOnPhone={open} />, container);
    await flush();
    const item = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-palette-item')).find((b) =>
        b.textContent?.includes('Continue on phone'),
      );
    expect(item()?.textContent).toContain('QR code and link · opens at Method · 0 %');
    item()!.click();
    expect(open).toHaveBeenCalledTimes(1);

    // Pasted text: shown, disabled, with the reason
    render(null, container);
    await engine.loadDocument(docFrom(['Pasted words only.'], null), 0);
    render(<CommandPalette engine={engine} open onClose={() => undefined} onContinueOnPhone={open} />, container);
    await flush();
    expect(item()?.getAttribute('aria-disabled')).toBe('true');
    expect(item()?.textContent).toContain(NO_URL_REASON);
    item()!.click();
    expect(open).toHaveBeenCalledTimes(1);

    // The web reader passes no handler
    render(null, container);
    render(<CommandPalette engine={engine} open onClose={() => undefined} />, container);
    await flush();
    expect(item()).toBeUndefined();
  });

  it('context menu: last item; left out without an address; disabled for private hosts', async () => {
    const req = { x: 10, y: 10, tokenIndex: 2, selection: null };
    const labels = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-context-item')).map((b) => b.textContent);
    const open = vi.fn();

    await engine.loadDocument(docFrom(['Words on a public page here.']), 0);
    render(<ContextMenu engine={engine} request={req} onClose={() => undefined} onShowOnPage={() => undefined} onContinueOnPhone={open} />, container);
    await flush();
    expect(labels().at(-1)).toBe('Continue on phone…');
    container.querySelectorAll<HTMLButtonElement>('.nova-context-item')[labels().length - 1].click();
    expect(open).toHaveBeenCalledTimes(1);

    render(null, container);
    await engine.loadDocument(docFrom(['Words on a local page here.'], 'http://localhost:3000/a'), 0);
    render(<ContextMenu engine={engine} request={req} onClose={() => undefined} onShowOnPage={() => undefined} onContinueOnPhone={open} />, container);
    await flush();
    const last = Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-context-item')).at(-1)!;
    expect(last.textContent).toBe('Continue on phone…');
    expect(last.disabled).toBe(true);
    expect(last.title).toBe(PRIVATE_URL_REASON);

    render(null, container);
    await engine.loadDocument(docFrom(['Pasted words here.'], null), 0);
    render(<ContextMenu engine={engine} request={req} onClose={() => undefined} onShowOnPage={() => undefined} onContinueOnPhone={open} />, container);
    await flush();
    expect(labels()).not.toContain('Continue on phone…');
  });

  it('card: QR, place, link, copy; the reading position does not move', async () => {
    const doc = docFrom([
      'An attention function can be described as mapping a query and a set of key-value pairs to an output.',
      FILLER(10, 'k'),
    ]);
    await engine.loadDocument(doc, 0);
    const idx = tokenOf(doc, 'mapping');
    engine.seekToToken(idx);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    render(<ContinueCard engine={engine} open onClose={() => undefined} webBase={BASE} />, container);
    await flush();
    const card = container.querySelector('.nova-continue-card')!;
    expect(card.querySelector('.nova-continue-qr svg path')?.getAttribute('d')?.length).toBeGreaterThan(100);
    expect(card.querySelector('.nova-continue-at-place')?.textContent).toMatch(/^Method · \d+ %$/);
    expect(card.querySelector('.nova-continue-at-quote')?.textContent).toContain('mapping a query and a set');
    const href = card.querySelector('.nova-continue-url')!.getAttribute('title')!;
    expect(href).toContain('#at=');
    expect(href).toContain('&q=mapping+a+query+and+a+set');
    expect(card.querySelector('.nova-continue-foot')?.textContent).toBe(
      'Your phone loads the page itself. Nothing is stored or synced.',
    );

    const copy = card.querySelector<HTMLButtonElement>('.nova-continue-copy')!;
    copy.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(href);
    expect(copy.textContent).toBe('Copied');
    expect(copy.classList.contains('is-done')).toBe(true);
    expect(engine.currentIndex.value).toBe(idx);
  });

  it('card: the reason instead of a code when the address is private', async () => {
    await engine.loadDocument(docFrom(['Local words.'], 'file:///C:/a.html'), 0);
    render(<ContinueCard engine={engine} open onClose={() => undefined} />, container);
    await flush();
    expect(container.querySelector('.nova-continue-qr')).toBeNull();
    expect(container.querySelector('.nova-continue-off')?.textContent).toBe(PRIVATE_URL_REASON);
  });

  it('the QR matrix is real (error correction M)', () => {
    const a = qrSvgPath('https://reader.nova-projects.cc/?url=x#at=1.0&q=a');
    expect(a.size).toBeGreaterThan(21 + 8 - 1);
    expect(a.d.startsWith('M4 4h1v1h-1z')).toBe(true); // finder pattern corner inside the quiet zone
  });

  it('landing: Reader, line focus and reading position on the word, Go back to the phone place', async () => {
    const web: Platform = { ...noopPlatform, kind: 'web' };
    setPlatform(web);
    const doc = docFrom(['Alpha beta gamma delta epsilon zeta eta theta.', FILLER(20, 'l')]);
    await engine.loadDocument(doc, 0);
    engine.setMode('guided');
    const target = tokenOf(doc, 'delta');
    engine.landAt(target, { endToken: target + 3, backTo: 40 });
    expect(engine.mode.value).toBe('prose');
    expect(engine.currentIndex.value).toBe(target);
    expect(engine.readingPosition.value ?? engine.currentIndex.value).toBe(target);
    expect(engine.viewRequest.value).toMatchObject({ type: 'peek', token: target, endToken: target + 3 });
    expect(engine.backStack.value.at(-1)).toMatchObject({ reason: 'phone', restoreIndex: 40 });
    engine.goBack();
    expect(engine.currentIndex.value).toBe(40);
  });

  it("web: lands on the found word and offers the phone's own saved place as Go back", async () => {
    setPlatform({ ...noopPlatform, kind: 'web' });
    const doc = docFrom(['Alpha beta gamma delta epsilon zeta eta theta.', FILLER(20, 'w')]);
    await storageClient.saveDocument(doc);
    await storageClient.saveSession({
      docId: doc.id,
      url: doc.meta.url,
      title: doc.meta.title,
      tokenIndex: 60,
      totalTokens: doc.tokens.length,
      mode: 'guided',
      updatedAt: Date.now(),
    });
    const target = tokenOf(doc, 'gamma');
    const notice = await landAtPlace(engine, doc, { at: 1, q: ['gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'], w: 0 });
    expect(notice).toBeNull();
    expect(engine.mode.value).toBe('prose');
    expect(engine.currentIndex.value).toBe(target);
    expect(engine.backStack.value.at(-1)).toMatchObject({ reason: 'phone', restoreIndex: 60 });

    const engine2 = new ReaderEngine();
    const missed = await landAtPlace(engine2, doc, { at: 50, q: ['no', 'such', 'words', 'in', 'this', 'text'], w: 0 });
    expect(missed).toBe("Opened near 50 %; the exact line wasn't found.");
    engine2.dispose();
  });
});
