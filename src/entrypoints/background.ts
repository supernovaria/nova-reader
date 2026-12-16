import { setPendingPlay } from '../storage/pending-play';
import { writeStatsDelta } from '../storage/stats-store';
import { assembleDocument } from '../ingestion/assemble';
import { ingestMarkdown } from '../ingestion/markdown-ingestor';
import { STORAGE_KEYS } from '../shared/constants';
import { DEFAULT_SETTINGS, validateSettings, type NovaSettings } from '../shared/settings';
import type { ReaderMode, ReaderSurface, RuntimeMessage } from '../shared/types';
import { getDocument, getSession, saveDocument, saveSession } from '../storage/idb-store';
import {
  menuAction,
  menuUpdates,
  MENU_ITEMS,
  MENU_OPEN_SIDEPANEL,
  type MenuAction,
} from './context-menu';
import { buildTextFragmentUrl } from '../shared/find-on-page';
import { readStoredSettings, SETTINGS_STORAGE_KEYS } from '../storage/settings-store';
import { handleDbRpc } from '../storage/storage-client';

interface ExtractResult {
  ok: boolean;
  docId?: string;
  url?: string;
  error?: string;
  startToken?: number;
}

/** Where a menu item wants the reader to start */
interface LaunchStart {
  startToken?: number;
  mode?: ReaderMode;
  play?: boolean;
}

let cachedSettings: NovaSettings = { ...DEFAULT_SETTINGS };
let settingsLoaded = false;

async function refreshCachedSettings(): Promise<NovaSettings> {
  try {
    const stored = await chrome.storage.sync.get(SETTINGS_STORAGE_KEYS);
    cachedSettings = readStoredSettings(stored).settings;
  } catch {
    cachedSettings = { ...DEFAULT_SETTINGS };
  }
  settingsLoaded = true;
  return cachedSettings;
}

void refreshCachedSettings();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync') return;
  const change = changes[STORAGE_KEYS.settings];
  if (change?.newValue && typeof change.newValue === 'object') {
    cachedSettings = validateSettings(change.newValue as Record<string, unknown>);
    settingsLoaded = true;
  }
});

function createContextMenus(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    for (const item of MENU_ITEMS) {
      chrome.contextMenus.create({ id: item.id, title: item.title, contexts: item.contexts });
    }
  });
}

/** Called on right mousedown (before the menu opens) with what is under the pointer */
function applyMenuContext(hasSelection: boolean, hasWord: boolean): void {
  if (!chrome.contextMenus?.update) return;
  for (const u of menuUpdates({ hasSelection, hasWord })) {
    void Promise.resolve(chrome.contextMenus.update(u.id, { title: u.title, enabled: u.enabled })).catch(() => undefined);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  createContextMenus();
  void refreshCachedSettings();
});

chrome.runtime.onStartup?.addListener(() => {
  void refreshCachedSettings();
});

function openSidePanelSync(windowId: number | undefined): void {
  if (windowId !== undefined && chrome.sidePanel?.open) {
    void chrome.sidePanel.open({ windowId }).catch(() => undefined);
  }
  void chrome.storage.local.set({
    novaSidePanelState: { status: 'loading', updatedAt: Date.now() },
  });
}

function setSidePanelReady(docId: string): void {
  void chrome.storage.local.set({
    novaSidePanelState: { status: 'ready', docId, updatedAt: Date.now() },
  });
}

function setSidePanelError(error: string): void {
  void chrome.storage.local.set({
    novaSidePanelState: { status: 'error', error, updatedAt: Date.now() },
  });
}

async function extractFromTab(
  tabId: number,
  onlySelection: boolean,
  locate?: 'selection' | 'pointer',
): Promise<ExtractResult> {
  const msg: RuntimeMessage = { type: 'NOVA_EXTRACT_PAGE', onlySelection, locate };
  try {
    const res = (await chrome.tabs.sendMessage(tabId, msg)) as ExtractResult | undefined;
    return res ?? { ok: false };
  } catch {
    // Content script wasn't loaded (e.g. tab existed before extension reload/install); inject and retry
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['dist/content.js'],
    });
    const res = (await chrome.tabs.sendMessage(tabId, msg)) as ExtractResult | undefined;
    return res ?? { ok: false };
  }
}

/**
 * Stores the start point as the document's reading session, so every surface (tab,
 * window, side panel) restores it when it loads the document.
 */
async function saveStartSession(docId: string, start: LaunchStart): Promise<void> {
  if (typeof start.startToken !== 'number') return;
  const doc = await getDocument(docId);
  if (!doc) return;
  // keep the sections marked unread
  const prev = await getSession(docId).catch(() => undefined);
  await saveSession({
    ...(prev?.unread?.length ? { unread: prev.unread } : {}),
    docId,
    url: doc.meta.url,
    title: doc.meta.title,
    tokenIndex: start.startToken,
    totalTokens: doc.tokens.length,
    mode: start.mode ?? cachedSettings.defaultMode,
    updatedAt: Date.now(),
  });
}

async function openReaderWindowOrTab(
  docId: string,
  mode: 'window' | 'tab',
  settings: NovaSettings,
): Promise<void> {
  const url = chrome.runtime.getURL(
    `dist/reader.html?doc=${encodeURIComponent(docId)}&surface=${mode}`,
  );
  if (mode === 'window') {
    await chrome.windows.create({
      url,
      type: 'popup',
      width: settings.windowWidth,
      height: settings.windowHeight,
    });
  } else {
    await chrome.tabs.create({ url });
  }
}

/**
 * Reveal a passage on the document's original page: reuse an open tab showing that
 * URL (its content script searches the live DOM), else open the URL with a
 * text fragment so Chrome scrolls to and highlights it natively.
 */
async function showOnOriginalPage(url: string, text: string): Promise<void> {
  const tabs = await chrome.tabs.query({});
  tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const revealMsg: RuntimeMessage = { type: 'NOVA_REVEAL_TEXT', url, text };
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    try {
      const res = (await chrome.tabs.sendMessage(tab.id, revealMsg)) as { ok?: boolean } | undefined;
      if (res?.ok) {
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId !== undefined) {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
        }
        return;
      }
    } catch {
      // No content script in this tab (restricted page or opened before install)
    }
  }
  await chrome.tabs.create({ url: buildTextFragmentUrl(url, text) });
}

async function launchDoc(
  docId: string,
  surface: ReaderSurface,
  tab?: { id?: number; windowId?: number },
  sidePanelAlreadyOpened = false,
  start?: LaunchStart,
): Promise<void> {
  const settings = settingsLoaded ? cachedSettings : await refreshCachedSettings();
  if (start) await saveStartSession(docId, start).catch(() => undefined);
  if (start?.play && surface !== 'overlay') await setPendingPlay(docId).catch(() => undefined);

  if (surface === 'sidepanel') {
    if (!sidePanelAlreadyOpened && tab?.windowId !== undefined && chrome.sidePanel?.open) {
      await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
    }
    setSidePanelReady(docId);
    return;
  }

  if (surface === 'overlay') {
    let targetTabId = tab?.id;
    if (targetTabId === undefined) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      targetTabId = active?.id;
    }

    if (targetTabId !== undefined) {
      const openMsg: RuntimeMessage = {
        type: 'NOVA_OPEN_OVERLAY',
        docId,
        startToken: start?.startToken,
        mode: start?.mode,
        play: start?.play,
      };
      try {
        const res = (await chrome.tabs.sendMessage(targetTabId, openMsg)) as { ok?: boolean } | undefined;
        if (res?.ok) return;
      } catch {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: targetTabId },
            files: ['dist/content.js'],
          });
          const res = (await chrome.tabs.sendMessage(targetTabId, openMsg)) as { ok?: boolean } | undefined;
          if (res?.ok) return;
        } catch {
          // Fall through to window fallback on restricted pages
        }
      }
    }

    await openReaderWindowOrTab(docId, 'window', settings);
    return;
  }

  await openReaderWindowOrTab(docId, surface === 'window' ? 'window' : 'tab', settings);
}

async function handleSelectionFallback(
  selectionText: string,
  surface: ReaderSurface,
  tab?: { id?: number; windowId?: number; title?: string; url?: string },
  sidePanelAlreadyOpened = false,
): Promise<void> {
  const raw = ingestMarkdown(selectionText, {
    title: tab?.title?.trim() || 'Selection',
    sourceType: 'selection',
    url: tab?.url,
  });
  const doc = assembleDocument(raw);
  await saveDocument(doc);
  const effectiveSurface: ReaderSurface = surface === 'overlay' ? 'window' : surface;
  await launchDoc(doc.id, effectiveSurface, tab, sidePanelAlreadyOpened);
}

async function handleCommandLaunch(tab?: chrome.tabs.Tab): Promise<void> {
  const targetSurface = cachedSettings.preferredSurface;
  const sidePanelSync = targetSurface === 'sidepanel';
  if (sidePanelSync) {
    openSidePanelSync(tab?.windowId);
  }

  const settings = settingsLoaded ? cachedSettings : await refreshCachedSettings();
  const effectiveSurface = settings.preferredSurface;

  let targetTab = tab;
  if (!targetTab?.id) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    targetTab = active;
  }
  if (!targetTab?.id) {
    if (sidePanelSync) setSidePanelError('No active tab available.');
    return;
  }

  try {
    let extracted = await extractFromTab(targetTab.id, true);
    if (!extracted.ok || !extracted.docId) {
      extracted = await extractFromTab(targetTab.id, false);
    }
    if (!extracted.ok || !extracted.docId) {
      if (effectiveSurface === 'sidepanel' || sidePanelSync) {
        setSidePanelError('Could not extract readable text from this page.');
      }
      return;
    }

    await launchDoc(extracted.docId, effectiveSurface, targetTab, sidePanelSync);
  } catch (err) {
    if (effectiveSurface === 'sidepanel' || sidePanelSync) {
      setSidePanelError(err instanceof Error ? err.message : String(err));
    }
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'launch-nova-reader') return;
  void handleCommandLaunch(tab);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const action: MenuAction | null = menuAction(info.menuItemId, Boolean(info.selectionText?.trim()), cachedSettings.lastPacedMode);
  if (!action) return;
  const isSidePanelMenu = info.menuItemId === MENU_OPEN_SIDEPANEL;
  const targetSurface: ReaderSurface = isSidePanelMenu ? 'sidepanel' : cachedSettings.preferredSurface;
  const sidePanelSync = targetSurface === 'sidepanel';

  // Synchronous sidePanel.open BEFORE any await to preserve transient user gesture
  if (sidePanelSync) {
    openSidePanelSync(tab?.windowId);
  }

  const onlySelection = action.onlySelection;

  void (async () => {
    const settings = settingsLoaded ? cachedSettings : await refreshCachedSettings();
    const resolvedSurface: ReaderSurface = isSidePanelMenu ? 'sidepanel' : settings.preferredSurface;
    // "Read from here" plays in the paced mode used last, which may have changed since
    const mode = action.play ? settings.lastPacedMode : action.mode;

    if (!tab?.id) {
      if (info.selectionText?.trim()) {
        await handleSelectionFallback(info.selectionText, resolvedSurface, tab, sidePanelSync);
      } else if (sidePanelSync) {
        setSidePanelError('No active tab available.');
      }
      return;
    }

    try {
      const extracted = await extractFromTab(tab.id, onlySelection, action.locate);
      if (extracted.ok && extracted.docId) {
        const start: LaunchStart | undefined = action.locate
          ? { startToken: extracted.startToken, mode, play: action.play }
          : undefined;
        await launchDoc(extracted.docId, resolvedSurface, tab, sidePanelSync, start);
        return;
      }
      if (onlySelection && info.selectionText?.trim()) {
        await handleSelectionFallback(info.selectionText, resolvedSurface, tab, sidePanelSync);
        return;
      }
      if (resolvedSurface === 'sidepanel' || sidePanelSync) {
        setSidePanelError('No readable content found.');
      }
    } catch {
      if (info.selectionText?.trim()) {
        await handleSelectionFallback(info.selectionText, resolvedSurface, tab, sidePanelSync);
      } else if (resolvedSurface === 'sidepanel' || sidePanelSync) {
        setSidePanelError('Cannot read restricted page.');
      }
    }
  })();
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (message.type === 'NOVA_DB_RPC') {
    handleDbRpc(message.call)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err: unknown) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    return true;
  }

  if (message.type === 'NOVA_SHOW_ON_PAGE') {
    void showOnOriginalPage(message.url, message.text)
      .then(() => sendResponse({ ok: true }))
      .catch((err: unknown) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    return true;
  }

  if (message.type === 'NOVA_LAUNCH_DOC') {
    void launchDoc(message.docId, message.surface, sender.tab, message.surface === 'sidepanel')
      .then(() => sendResponse({ ok: true }))
      .catch((err: unknown) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    return true;
  }

  if (message.type === 'NOVA_MENU_CONTEXT') {
    applyMenuContext(message.hasSelection, message.hasWord);
    sendResponse({ ok: true });
    return false;
  }

  // This worker is the only writer of STORAGE_KEYS.stats; writes are queued in order
  if (message.type === 'NOVA_STATS_ADD') {
    void writeStatsDelta({
      day: message.day,
      words: message.words,
      activeMs: message.activeMs,
      finished: message.finished,
    }).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }

  return false;
});
