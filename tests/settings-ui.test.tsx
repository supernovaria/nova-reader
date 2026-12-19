import { render } from 'preact';
import { useState } from 'preact/hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActionId } from '../src/shared/actions';
import type { Keymap } from '../src/shared/keymap';
import { setPlatform } from '../src/platform';
import { createWebPlatform } from '../src/platform/web';
import { DEFAULT_SETTINGS, SETTING_DESCRIPTORS, searchSettings, settingShownOn } from '../src/shared/setting-descriptors';
import type { NovaSettings } from '../src/shared/settings';
import type { NovaDocument, Token } from '../src/shared/types';
import { settingsSheetOpen } from '../src/ui/overlay-state';
import { KeyHelpTable } from '../src/ui/settings/KeyHelp';
import { groupSettings, SettingsView } from '../src/ui/settings/SettingsView';
import { SimplePanel } from '../src/ui/settings/SimplePanel';
import { guardKeyDown } from '../src/ui/settings/settings-ui-state';
import {
  menuAction,
  menuUpdates,
  MENU_OPEN_AT,
  MENU_READ_FROM_HERE,
  MENU_READ_PAGE,
  MENU_READ_SELECTION,
} from '../src/entrypoints/context-menu';
import { locateTextInDoc } from '../src/shared/locate-text';

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** SettingsView with its own settings / keymap state, as the sheet and options page wire it */
function Harness(props: { initialKeymap?: Keymap; initial?: Partial<NovaSettings> }) {
  const [settings, setSettings] = useState<NovaSettings>({ ...DEFAULT_SETTINGS, ...props.initial });
  const [keymap, setKeymap] = useState<Keymap>(props.initialKeymap ?? {});
  const [closed, setClosed] = useState<readonly string[]>([]);
  return (
    <SettingsView
      variant="page"
      settings={settings}
      keymap={keymap}
      onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))}
      onSetKeys={(id: ActionId, keys) =>
        setKeymap((k) => {
          const next = { ...k };
          if (keys === null) delete next[id];
          else next[id] = keys;
          return next;
        })
      }
      onResetKeys={() => setKeymap({})}
      closedGroups={closed}
      onClosedGroupsChange={setClosed}
      advanced={false}
      onAdvancedChange={() => undefined}
    />
  );
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('All settings view', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('choosing a group in the sidebar shows it alone and folds the others', async () => {
    render(<Harness />, container);
    await flush();
    const navButton = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('.nova-allset-nav button')].find((b) => b.textContent?.startsWith(label))!;
    const expanded = () =>
      [...container.querySelectorAll<HTMLButtonElement>('.nova-set-group-head')].filter((b) => b.getAttribute('aria-expanded') === 'true');
    expect(expanded().length).toBeGreaterThan(1);
    navButton('Reader').click();
    await flush();
    expect(expanded().map((b) => b.textContent)).toHaveLength(1);
    expect(expanded()[0].textContent).toContain('Reader');
    navButton('Keyboard').click();
    await flush();
    expect(expanded()).toHaveLength(1);
    expect(expanded()[0].textContent).toContain('Keyboard');
  });

  it('focuses the search on open, except on touch-only screens (no pop-up keyboard)', async () => {
    const original = window.matchMedia;
    const setTouchOnly = (on: boolean) => {
      window.matchMedia = ((q: string) => ({
        matches: on && q.includes('pointer: coarse'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        onchange: null,
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    };
    try {
      setTouchOnly(false);
      render(<Harness />, container);
      await flush();
      expect(document.activeElement?.tagName).toBe('INPUT');
      render(null, container);
      (document.activeElement as HTMLElement | null)?.blur();
      setTouchOnly(true);
      render(<Harness />, container);
      await flush();
      expect(document.activeElement?.tagName).not.toBe('INPUT');
    } finally {
      window.matchMedia = original;
    }
  });

  it('renders a row for every visible setting, straight from the descriptors', async () => {
    render(<Harness />, container);
    await flush();
    const visible = SETTING_DESCRIPTORS.filter((d) => d.control.type !== 'hidden');
    for (const d of visible) {
      expect(container.querySelector(`[data-setting="${d.key}"]`), d.key).not.toBeNull();
    }
    expect(container.querySelectorAll('[data-setting]').length).toBe(visible.length);
    // Hidden ones never show
    expect(container.querySelector('[data-setting="lastPacedMode"]')).toBeNull();
  });

  it('the web build leaves out extension-only settings, in the list and in search', async () => {
    setPlatform(createWebPlatform());
    try {
      render(<Harness />, container);
      await flush();
      for (const key of ['preferredSurface', 'windowWidth', 'windowHeight']) {
        expect(container.querySelector(`[data-setting="${key}"]`), key).toBeNull();
      }
      expect(container.querySelector('[data-setting="defaultMode"]')).not.toBeNull();
      const shown = SETTING_DESCRIPTORS.filter((d) => settingShownOn(d, 'web'));
      expect(container.querySelectorAll('[data-setting]').length).toBe(shown.length);
      expect(searchSettings('window', 'web').map((d) => d.key)).not.toContain('windowWidth');
      expect(searchSettings('window', 'extension').map((d) => d.key)).toContain('windowWidth');
      expect(groupSettings('', 'web').flatMap((g) => g.items.map((d) => d.key))).not.toContain('preferredSurface');
    } finally {
      setPlatform(null);
    }
  });

  it('extension-only settings are marked, and none of them is in the simple panel', () => {
    const extOnly = SETTING_DESCRIPTORS.filter((d) => d.platforms && !d.platforms.includes('web')).map((d) => d.key);
    expect(extOnly).toEqual(expect.arrayContaining(['preferredSurface', 'windowWidth', 'windowHeight']));
    expect(SETTING_DESCRIPTORS.filter((d) => d.simple && d.platforms && !d.platforms.includes('web'))).toEqual([]);
  });

  it('search filters rows, highlights the match and hides groups with nothing left', async () => {
    render(<Harness />, container);
    await flush();
    typeInto(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'bionic');
    await flush();
    const rows = [...container.querySelectorAll<HTMLElement>('[data-setting]')].map((r) => r.dataset.setting);
    expect(rows).toEqual(['bionicMode', 'bionicStrength', 'bionicEveryNth', 'bionicRestOpacity']);
    expect(container.querySelector('mark.nova-set-hit')?.textContent?.toLowerCase()).toBe('bionic');
    expect(container.querySelector('[data-group="speed"]')).toBeNull();
    // The (i) shows once, not on every bionic row
    expect(container.querySelectorAll('.nova-set-info').length).toBe(1);

    typeInto(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'bookmark');
    await flush();
    expect(container.querySelectorAll('[data-setting]').length).toBe(0);
    expect(container.querySelector('[data-action="bookmark.sentence"]')).not.toBeNull();
  });

  it('shows reset only on changed values, and resets to the default', async () => {
    render(<Harness />, container);
    await flush();
    const row = () => container.querySelector<HTMLElement>('[data-setting="wpm"]')!;
    expect(row().querySelector('.nova-set-reset')!.classList.contains('is-shown')).toBe(false);
    row().querySelector<HTMLButtonElement>('button[aria-label="Increase Speed"]')!.click();
    await flush();
    expect(row().querySelector('output')!.textContent).toBe('320 wpm');
    expect(row().querySelector('.nova-set-reset')!.classList.contains('is-shown')).toBe(true);
    row().querySelector<HTMLButtonElement>('.nova-set-reset')!.click();
    await flush();
    expect(row().querySelector('output')!.textContent).toBe('310 wpm');
  });

  it('disables dependent settings until their switch is on', async () => {
    render(<Harness />, container);
    await flush();
    const strength = () => container.querySelector<HTMLElement>('[data-setting="bionicStrength"]')!;
    expect(strength().classList.contains('is-disabled')).toBe(true);
    container.querySelector<HTMLButtonElement>('[data-setting="bionicMode"] [role="switch"]')!.click();
    await flush();
    expect(strength().classList.contains('is-disabled')).toBe(false);
  });

  it('flags a key used twice in the same mode on both rows, but not keys split by mode', async () => {
    render(<Harness initialKeymap={{ 'bookmark.sentence': ['s'] }} />, container);
    await flush();
    const slower = container.querySelector<HTMLElement>('[data-action="speed.slower"]')!;
    const bookmark = container.querySelector<HTMLElement>('[data-action="bookmark.sentence"]')!;
    expect(slower.classList.contains('is-conflict')).toBe(true);
    expect(bookmark.classList.contains('is-conflict')).toBe(true);
    expect(bookmark.querySelector('.nova-keyed-warn')!.textContent).toContain('Slower');
    // ↑ is "Line up" in Reader and "Previous paragraph" elsewhere: not a clash
    expect(container.querySelector('[data-action="reader.lineUp"]')!.classList.contains('is-conflict')).toBe(false);
    expect(container.querySelector('[data-action="nav.paragraphBack"]')!.classList.contains('is-conflict')).toBe(false);
  });

  it('records a new key for an action, and a quick second key makes a sequence', async () => {
    render(<Harness />, container);
    await flush();
    const row = () => container.querySelector<HTMLElement>('[data-action="bookmark.sentence"]')!;
    row().querySelector<HTMLButtonElement>('.nova-keyed-add')!.click();
    await flush();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    await flush();
    expect([...row().querySelectorAll('.nova-keyed-chip > span')].map((s) => s.textContent)).toEqual(['b', 'q']);

    row().querySelector<HTMLButtonElement>('.nova-keyed-add')!.click();
    await flush();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    await flush();
    expect([...row().querySelectorAll('.nova-keyed-chip > span')].map((s) => s.textContent)).toEqual(['b', 'q', 'z x']);

    // Remove one, then reset to the default
    row().querySelector<HTMLButtonElement>('button[aria-label="Remove q from Bookmark sentence"]')!.click();
    await flush();
    expect([...row().querySelectorAll('.nova-keyed-chip > span')].map((s) => s.textContent)).toEqual(['b', 'z x']);
    row().querySelector<HTMLButtonElement>('.nova-set-reset')!.click();
    await flush();
    expect([...row().querySelectorAll('.nova-keyed-chip > span')].map((s) => s.textContent)).toEqual(['b']);
  });

  it('mode tabs show only the actions that work in that mode', async () => {
    render(<Harness />, container);
    await flush();
    const tab = (name: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('.nova-keyed-bar [role="radio"]')].find((b) => b.textContent === name)!;
    tab('Reader').click();
    await flush();
    expect(container.querySelector('[data-action="reader.lineUp"]')).not.toBeNull();
    expect(container.querySelector('[data-action="nav.paragraphBack"]')).toBeNull();
    tab('RSVP').click();
    await flush();
    expect(container.querySelector('[data-action="reader.lineUp"]')).toBeNull();
    expect(container.querySelector('[data-action="nav.paragraphBack"]')).not.toBeNull();
  });
});

describe('Simple panel', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    render(null, container);
    container.remove();
  });

  function Panel(props: { mode?: 'rsvp' | 'prose'; onAll?: () => void }) {
    const [s, set] = useState<NovaSettings>({ ...DEFAULT_SETTINGS });
    const [adv, setAdv] = useState(false);
    return (
      <SimplePanel
        settings={s}
        onChange={(p) => set((x) => ({ ...x, ...p }))}
        mode={props.mode}
        advanced={adv}
        onAdvancedChange={setAdv}
        onOpenAll={props.onAll ?? (() => undefined)}
      />
    );
  }

  it('− / + step speed by the speed step and size / width by one', async () => {
    render(<Panel mode="prose" />, container);
    await flush();
    const out = (label: string) =>
      container.querySelector(`button[aria-label="Increase ${label}"]`)!.parentElement!.querySelector('output')!.textContent;
    container.querySelector<HTMLButtonElement>('button[aria-label="Increase speed"]')!.click();
    container.querySelector<HTMLButtonElement>('button[aria-label="Decrease text size"]')!.click();
    container.querySelector<HTMLButtonElement>('button[aria-label="Increase width"]')!.click();
    await flush();
    expect(out('speed')).toBe('320 wpm');
    expect(out('text size')).toBe('18 px');
    expect(out('width')).toBe('66 ch');
  });

  it('in RSVP the size row sets the word size', async () => {
    render(<Panel mode="rsvp" />, container);
    await flush();
    expect(container.querySelector('button[aria-label="Increase word size"]')).not.toBeNull();
  });

  it('one switch hides all three kinds of back matter; turning "always open" on opens All settings', async () => {
    let opened = 0;
    render(<Panel onAll={() => opened++} />, container);
    await flush();
    const back = container.querySelector<HTMLButtonElement>('[aria-label="Hide references, appendix and comments"]')!;
    expect(back.getAttribute('aria-checked')).toBe('true');
    back.click();
    await flush();
    expect(back.getAttribute('aria-checked')).toBe('false');
    container.querySelector<HTMLButtonElement>('[aria-label="Always open all settings"]')!.click();
    await flush();
    expect(opened).toBe(1);
  });
});

describe('`?` shortcut table', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    render(null, container);
    container.remove();
  });

  const rowCells = (label: string) => {
    const row = [...container.querySelectorAll('tbody tr')].find((r) => r.firstElementChild?.textContent === label)!;
    return [...row.children] as HTMLElement[];
  };

  it('focuses the current mode; clicking a mode heading moves the focus', async () => {
    render(<KeyHelpTable mode="prose" keymap={{}} />, container);
    await flush();
    expect(container.querySelector('th.is-focus')!.textContent).toContain('Reader');
    // "Line up" works in Reader, so its action label is in the accent; keys stay neutral
    expect(rowCells('Line up')[0].className).toContain('is-applies');
    expect(rowCells('Line up')[4].className).toBe('is-focus');
    expect(rowCells('Line up')[1].textContent).toBe('–');

    [...container.querySelectorAll<HTMLButtonElement>('th button')].find((b) => b.textContent?.startsWith('RSVP'))!.click();
    await flush();
    expect(container.querySelector('th.is-focus')!.textContent).toContain('RSVP');
    expect(rowCells('Line up')[1].className).toBe('is-focus');
    expect(rowCells('Line up')[4].className).toBe('');
    expect(rowCells('Line up')[0].className).not.toContain('is-applies');
    expect(rowCells('Previous paragraph')[0]?.className ?? 'is-applies').toContain('is-applies');
    // Actions for every mode span the columns and always apply
    expect((rowCells("Play / pause")[1] as HTMLTableCellElement).colSpan).toBe(4);
    expect(rowCells('Play / pause')[0].className).toContain('is-applies');
  });

  it('shows the keys as currently bound', async () => {
    render(<KeyHelpTable mode="rsvp" keymap={{ 'bookmark.sentence': ['Shift+b', 'n'] }} />, container);
    await flush();
    expect([...rowCells('Bookmark sentence')[1].querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['B', 'n']);
  });
});

describe('settings key guard', () => {
  afterEach(() => {
    settingsSheetOpen.value = false;
  });

  it('holds reader shortcuts back while the sheet is open, but lets Escape through', () => {
    const seen: string[] = [];
    const later = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener('keydown', later, { capture: true });
    try {
      settingsSheetOpen.value = true;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      settingsSheetOpen.value = false;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    } finally {
      window.removeEventListener('keydown', later, { capture: true });
    }
    expect(seen).toEqual(['Escape', 'd']);
    expect(typeof guardKeyDown).toBe('function');
  });
});

describe('context menu', () => {
  it('enables the "from here" items only when a word or selection was right-clicked', () => {
    const none = menuUpdates({ hasSelection: false, hasWord: false });
    expect(none.every((u) => !u.enabled)).toBe(true);
    expect(none.find((u) => u.id === MENU_READ_FROM_HERE)!.title).toBe('Read from here (right-click a word)');
    const word = menuUpdates({ hasSelection: false, hasWord: true });
    expect(word.every((u) => u.enabled)).toBe(true);
    expect(word.find((u) => u.id === MENU_OPEN_AT)!.title).toBe('Open full page here');
    const sel = menuUpdates({ hasSelection: true, hasWord: false });
    expect(sel.find((u) => u.id === MENU_OPEN_AT)!.title).toBe('Open full page at the selection');
  });

  it('maps items to what they open', () => {
    expect(menuAction(MENU_READ_PAGE, false, 'rsvp')).toEqual({ onlySelection: false });
    expect(menuAction(MENU_READ_SELECTION, true, 'rsvp')).toEqual({ onlySelection: true });
    expect(menuAction(MENU_READ_FROM_HERE, false, 'rsvp')).toEqual({
      onlySelection: false,
      locate: 'pointer',
      mode: 'rsvp',
      play: true,
    });
    expect(menuAction(MENU_OPEN_AT, true, 'guided')).toEqual({
      onlySelection: false,
      locate: 'selection',
      mode: 'prose',
      play: false,
    });
    expect(menuAction('something-else', false, 'rsvp')).toBeNull();
  });

  it('finds the clicked word in the document, using the words around it', () => {
    const words = 'The agent avoids side effects. Side effects are hard to define, so side effects need care.'.split(' ');
    const tokens = words.map((w, index) => ({ index, display: w, raw: w }) as unknown as Token);
    const doc = { tokens } as unknown as NovaDocument;
    // Third "side": the one followed by "effects need"
    expect(locateTextInDoc(doc, { text: 'side', before: 'hard to define, so ', after: ' effects need care.' })).toBe(12);
    // Second one (capitalised, sentence start)
    expect(locateTextInDoc(doc, { text: 'Side effects', before: 'avoids side effects. ', after: ' are hard' })).toBe(5);
    expect(locateTextInDoc(doc, { text: 'missing', before: '', after: '' })).toBeNull();
  });
});
