import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPlatform } from '../src/platform';
import { createWebPlatform } from '../src/platform/web';
import { STORAGE_KEYS } from '../src/shared/constants';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import type { ReadingSession } from '../src/shared/types';
import { formatLeft, leadInfo, sessionProgress, sourceLabel } from '../src/web/app/library';
import { pastedTitle } from '../src/web/app/open-input';
import { textFragmentUrl } from '../src/web/app/show-on-page';
import { StartScreen, type StartScreenProps } from '../src/web/app/StartScreen';
import { docIdFromHash, WebApp } from '../src/web/app/WebApp';
import { clearShareQuery, parseShareParams } from '../src/web/share';
import { importV1SettingsOnce, mapV1Settings, V1_IMPORTED_KEY } from '../src/web/v1-import';

afterEach(() => {
  setPlatform(null);
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('share target', () => {
  it('prefers url, then a URL inside text, then the text', () => {
    expect(parseShareParams('?title=T&text=x&url=https%3A%2F%2Fa.example%2Fp')).toEqual({ input: 'https://a.example/p', title: 'T' });
    expect(parseShareParams('?title=Post&text=Look%20at%20this%20https%3A%2F%2Fb.example%2Fq%3Fx%3D1.')).toEqual({
      input: 'https://b.example/q?x=1',
      title: 'Post',
    });
    expect(parseShareParams('?text=Some%20shared%20words')).toEqual({ input: 'Some shared words', title: undefined });
    // Some Android apps share the link in the title field: url, then text, then title
    expect(parseShareParams('?title=https%3A%2F%2Fc.example%2Fr')).toEqual({ input: 'https://c.example/r', title: undefined });
    expect(parseShareParams('?title=A%20paper%20https%3A%2F%2Fc.example%2Fr&text=no%20link%20here')).toEqual({
      input: 'https://c.example/r',
      title: 'A paper',
    });
    expect(parseShareParams('?title=https%3A%2F%2Fc.example%2Ft&text=see%20https%3A%2F%2Fd.example%2Fs')).toEqual({
      input: 'https://d.example/s',
      title: 'https://c.example/t',
    });
    expect(parseShareParams('?title=Only')).toBeNull();
    expect(parseShareParams('')).toBeNull();
  });

  it('clears the query and keeps the hash', () => {
    const replaceState = vi.fn();
    clearShareQuery({ search: '?url=x', pathname: '/nova-reader/index.html', hash: '#doc=1' } as Location, { state: null, replaceState } as unknown as History);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/nova-reader/index.html#doc=1');
    replaceState.mockClear();
    clearShareQuery({ search: '?foo=1', pathname: '/', hash: '' } as Location, { state: null, replaceState } as unknown as History);
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('v1 settings import', () => {
  it('maps speed, size, citations and the theme', () => {
    expect(mapV1Settings({ wpm: 420, fontSize: 56, skipCitations: true, darkMode: 'dark', keyPause: 'x' })).toEqual({
      wpm: 420,
      rsvpFontSize: 56,
      skipCitations: true,
      theme: 'dark',
    });
    expect(mapV1Settings({ darkMode: 'light', backgroundColor: '#101010' }).theme).toBe('dark');
    expect(mapV1Settings({ darkMode: 'light', backgroundColor: '#fafaf9' }).theme).toBe('light');
    expect(mapV1Settings({ darkMode: 'system' }).theme).toBe('system');
  });

  it('runs once, writes only the v3 settings, never the old key', async () => {
    setPlatform(createWebPlatform());
    const old = JSON.stringify({ wpm: 450, darkMode: 'dark', fontSize: 48 });
    localStorage.setItem('novaReaderSettings', old);
    expect(await importV1SettingsOnce()).toMatchObject({ wpm: 450, theme: 'dark' });
    const stored = JSON.parse(localStorage.getItem(`nova:sync:${STORAGE_KEYS.settings}`) ?? '{}');
    expect(stored).toMatchObject({ wpm: 450, theme: 'dark' });
    expect(localStorage.getItem(`nova:local:${V1_IMPORTED_KEY}`)).toBeTruthy();
    expect(localStorage.getItem('novaReaderSettings')).toBe(old);
    // Second run: nothing
    localStorage.setItem('novaReaderSettings', JSON.stringify({ wpm: 200 }));
    expect(await importV1SettingsOnce()).toEqual({});
    expect(JSON.parse(localStorage.getItem(`nova:sync:${STORAGE_KEYS.settings}`) ?? '{}').wpm).toBe(450);
  });
});

describe('library helpers', () => {
  const md = '# A test\n\nFirst sentence here. The second sentence is where we stopped reading today.\n\n## References\n\nOne ref.';
  const doc = assembleDocument(ingestMarkdown(md, { title: 'A test' }));

  it('shows the sentence around the stopped-at word', () => {
    const idx = doc.tokens.findIndex((t) => t.display.startsWith('stopped'));
    const info = leadInfo(doc, { tokenIndex: idx }, 300, false);
    expect(info.word).toBe('stopped');
    expect(info.before).toBe('The second sentence is where we ');
    expect(info.after).toBe(' reading today.');
    expect(info.section).toBe('A test');
  });

  it('formats time left and progress', () => {
    expect(formatLeft(14 * 60_000)).toBe('14 min left');
    expect(formatLeft(72 * 60_000)).toBe('1 h 12 min left');
    expect(formatLeft(0)).toBe('Finished');
    expect(formatLeft(30_000)).toBe('under 1 min left');
    expect(sessionProgress({ tokenIndex: 99, totalTokens: 100 })).toBe(1);
    expect(sessionProgress({ tokenIndex: 25, totalTokens: 100 })).toBe(0.25);
    expect(sourceLabel({ url: 'https://arxiv.org/html/2407.04622v2' })).toBe('arxiv.org · 2407.04622');
    expect(sourceLabel({ url: 'https://www.paulgraham.com/x.html' })).toBe('paulgraham.com');
  });

  it('routes, titles and text fragments', () => {
    expect(docIdFromHash('#doc=abc123')).toBe('abc123');
    expect(docIdFromHash('')).toBeNull();
    expect(pastedTitle('Intro line\n\n# Real title\n\ntext')).toBe('Real title');
    expect(pastedTitle('Just some words')).toBe('Just some words');
    expect(textFragmentUrl('https://a.example/p#x', 'two words')).toBe('https://a.example/p#:~:text=two%20words');
    expect(textFragmentUrl('https://a.example/p', 'one two three four five six seven eight nine')).toBe(
      'https://a.example/p#:~:text=one%20two%20three%20four,six%20seven%20eight%20nine',
    );
  });
});

describe('StartScreen', () => {
  const base: StartScreenProps = {
    version: '3.2.1',
    lead: null,
    others: [],
    busy: null,
    error: null,
    stats: { today: 0, week: 0, wpm: 0 },
    onSubmit: () => undefined,
    onFiles: () => undefined,
    onOpen: () => undefined,
    onDelete: () => undefined,
    onShowStats: () => undefined,
    onShowSettings: () => undefined,
    onDismissError: () => undefined,
  };
  const session = (id: string, title: string): ReadingSession => ({
    docId: id,
    title,
    url: 'https://example.com/' + id,
    tokenIndex: 10,
    totalTokens: 100,
    mode: 'guided',
    updatedAt: 1,
  });

  it('empty library: the paste box, Ctrl+Enter reads', () => {
    const onSubmit = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    act(() => render(<StartScreen {...base} onSubmit={onSubmit} />, host));
    const ta = host.querySelector('textarea.nw-ta') as HTMLTextAreaElement;
    expect(ta).toBeTruthy();
    expect(host.textContent).toContain('v3.2.1');
    act(() => {
      ta.value = '# Hello\n\nworld';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    act(() => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledWith('# Hello\n\nworld');
  });

  it('with documents: continue leads, others list, delete asks first', () => {
    const onOpen = vi.fn();
    const onDelete = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const lead = { session: session('a', 'Lead doc'), progress: 0.62, leftMs: 14 * 60_000, info: null };
    const others = [{ session: session('b', 'Other doc'), progress: 0.1, leftMs: 60_000 * 5 }];
    act(() => render(<StartScreen {...base} lead={lead} others={others} onOpen={onOpen} onDelete={onDelete} />, host));
    expect(host.querySelector('h2')?.textContent).toBe('Lead doc');
    expect(host.textContent).toContain('62% · 14 min left');
    const play = host.querySelector('.nw-play') as HTMLButtonElement;
    expect(play.textContent).toContain('Continue in Guided');
    act(() => play.click());
    expect(onOpen).toHaveBeenCalledWith(lead.session, 'guided');
    const del = host.querySelector('.nw-ar .nw-del') as HTMLButtonElement;
    act(() => del.click());
    expect(onDelete).not.toHaveBeenCalled();
    const confirm = [...host.querySelectorAll('.nw-ar button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement;
    act(() => confirm.click());
    expect(onDelete).toHaveBeenCalledWith('b');
  });

  it('removing the lead does not leave the confirm open on the next document', () => {
    const onDelete = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const a = { session: session('a', 'Lead doc'), progress: 0.5, leftMs: 60_000, info: null };
    const b = { session: session('b', 'Next doc'), progress: 0.2, leftMs: 60_000, info: null };
    const leadRemove = () => host.querySelector('.nw-cont .nw-del') as HTMLButtonElement | null;
    const leadConfirm = () =>
      [...host.querySelectorAll('.nw-cont button')].find((el) => el.textContent === 'Remove') as HTMLButtonElement | undefined;
    act(() => render(<StartScreen {...base} lead={a} others={[b]} onDelete={onDelete} />, host));
    act(() => leadRemove()!.click());
    act(() => leadConfirm()!.click());
    expect(onDelete).toHaveBeenCalledWith('a');
    // The app removes it and the next document leads: it asks again before removing
    act(() => render(<StartScreen {...base} lead={b} others={[]} onDelete={onDelete} />, host));
    expect(host.querySelector('h2')?.textContent).toBe('Next doc');
    expect(leadConfirm()).toBeUndefined();
    expect(leadRemove()).not.toBeNull();
    expect(onDelete).toHaveBeenCalledTimes(1);
    act(() => render(null, host));
    host.remove();
  });

  it('shows speed, Hide citations and the theme as quick settings, wired to the settings patch', () => {
    const onQuickChange = vi.fn();
    for (const lead of [null, { session: session('a', 'Lead doc'), progress: 0.1, leftMs: 1, info: null }]) {
      const host = document.createElement('div');
      document.body.append(host);
      act(() =>
        render(<StartScreen {...base} lead={lead} quick={{ wpm: 300, wpmStep: 25, skipCitations: false, theme: 'system' }} onQuickChange={onQuickChange} />, host),
      );
      const row = host.querySelector('.nw-quick') as HTMLElement;
      expect(row.querySelector('output')?.textContent).toBe('300 wpm');
      act(() => (row.querySelector('[aria-label="Increase speed"]') as HTMLButtonElement).click());
      expect(onQuickChange).toHaveBeenLastCalledWith({ wpm: 325 });
      act(() => (row.querySelector('[role="switch"]') as HTMLButtonElement).click());
      expect(onQuickChange).toHaveBeenLastCalledWith({ skipCitations: true });
      const swatches = row.querySelectorAll<HTMLButtonElement>('.nova-simple-swatch');
      expect(swatches.length).toBe(5);
      expect(row.querySelector('[aria-checked="true"]')?.getAttribute('data-t')).toBe('system');
      act(() => (row.querySelector('[data-t="dark"]') as HTMLButtonElement).click());
      expect(onQuickChange).toHaveBeenLastCalledWith({ theme: 'dark' });
      onQuickChange.mockClear();
      act(() => render(null, host));
      host.remove();
    }
  });

  it('has no confirm card for linked URLs', () => {
    const host = document.createElement('div');
    document.body.append(host);
    act(() => render(<StartScreen {...base} />, host));
    expect(host.textContent).not.toContain('Read this page from');
    act(() => render(null, host));
    host.remove();
  });

  it('a one-line field reads on Enter', () => {
    const onSubmit = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const lead = { session: session('a', 'Lead doc'), progress: 0.1, leftMs: 1, info: null };
    act(() => render(<StartScreen {...base} lead={lead} onSubmit={onSubmit} />, host));
    const ta = host.querySelector('.nw-one textarea') as HTMLTextAreaElement;
    act(() => {
      ta.value = 'https://example.com/post';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledWith('https://example.com/post');
  });
});

describe('shared links', () => {
  it('a ?url= / share-target link is fetched straight away, with no confirm', async () => {
    setPlatform(createWebPlatform());
    const fetchSpy = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchSpy);
    const host = document.createElement('div');
    document.body.append(host);
    try {
      await act(async () => {
        render(<WebApp shared={{ input: 'https://example.com/post' }} />, host);
      });
      // Poll instead of a fixed wait: under a loaded full run the fetch can start late
      for (let i = 0; i < 100 && !(fetchSpy.mock.calls.length && host.querySelector('.nw-status')); i++) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }
      expect(fetchSpy).toHaveBeenCalled();
      expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain('example.com');
      expect(host.textContent).not.toContain('Read this page from');
      expect(host.querySelector('.nw-status')?.textContent).toMatch(/Fetching|Trying|Reading/);
    } finally {
      act(() => render(null, host));
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});

describe('start screen commands', () => {
  it('filters by every word, runs with Enter and closes', async () => {
    const { StartCommands, filterCommands } = await import('../src/web/app/StartCommands');
    const dark = vi.fn();
    const cmds = [
      { id: 'a', label: 'Theme: Dark', keywords: 'appearance', run: dark },
      { id: 'b', label: 'Theme: Light', keywords: 'appearance', run: vi.fn() },
      { id: 'c', label: 'Reading stats', run: vi.fn() },
    ];
    expect(filterCommands(cmds, 'theme dar').map((c) => c.id)).toEqual(['a']);
    expect(filterCommands(cmds, 'appearance').length).toBe(2);
    expect(filterCommands(cmds, '').length).toBe(3);
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    act(() => render(<StartCommands commands={cmds} onClose={onClose} />, host));
    const input = host.querySelector('input') as HTMLInputElement;
    act(() => {
      input.value = 'dark';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelectorAll('.nova-palette-item').length).toBe(1);
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(dark).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    act(() => render(null, host));
    host.remove();
  });

  it('Ctrl+K opens the command list and the gear opens the Reading panel', async () => {
    setPlatform(createWebPlatform());
    const host = document.createElement('div');
    document.body.append(host);
    const settle = async (until: () => boolean) => {
      for (let i = 0; i < 100 && !until(); i++) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }
    };
    try {
      await act(async () => {
        render(<WebApp />, host);
      });
      await settle(() => !!host.querySelector('.nw-top nav'));
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      });
      await settle(() => !!host.querySelector('[aria-label="Commands"][role="dialog"]'));
      expect(host.querySelector('[role="dialog"][aria-label="Commands"]')).not.toBeNull();
      expect(host.textContent).toContain('Theme: Dark');
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await act(async () => {
        (host.querySelector('.nw-top nav [aria-label="Settings"]') as HTMLButtonElement).click();
      });
      await settle(() => !!host.querySelector('[aria-label="Reading settings"][role="dialog"]'));
      expect(host.querySelector('[role="dialog"][aria-label="Reading settings"]')).not.toBeNull();
      expect(host.querySelector('.nova-allset-sheet')).toBeNull();
    } finally {
      act(() => render(null, host));
      host.remove();
    }
  });
});
