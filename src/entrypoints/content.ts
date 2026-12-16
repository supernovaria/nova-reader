import { h, render } from 'preact';
import { ReaderEngine } from '../engine/reader-engine';
import { assembleDocument } from '../ingestion/assemble';
import { captureLiveDom } from '../ingestion/dom-capture';
import { ingestHtml } from '../ingestion/html-ingestor';
import { HIGHLIGHT_NAMES } from '../shared/constants';
import { buildFontFacesCss } from '../shared/font-faces';
import { revealTextInPage, sameDocumentUrl } from '../shared/find-on-page';
import type { RuntimeMessage } from '../shared/types';
import { initSettingsStore } from '../storage/settings-store';
import { storageClient } from '../storage/storage-client';
import { ReaderApp } from '../ui/ReaderApp';
import cardsCss from '../ui/styles/cards.css';
import feedbackCss from '../ui/styles/feedback.css';
import rsvpCss from '../ui/styles/rsvp.css';
import searchCss from '../ui/styles/search.css';
import settingsCss from '../ui/styles/settings.css';
import shellCss from '../ui/styles/shell.css';
import stagesCss from '../ui/styles/stages.css';
import tokensCss from '../ui/styles/tokens.css';

const CONTENT_LOADED_KEY = '__NOVA_READER_CONTENT_LOADED__';
const OVERLAY_HOST_ID = 'nova-reader-overlay-host';
const FONTFACES_STYLE_ID = 'nova-reader-fontfaces';

let activeCleanup: (() => void) | null = null;
let activeShowOnPage: ((text: string) => boolean) | null = null;
const BACK_BTN_ID = 'nova-reader-back-btn';

function ensureFontFacesInjected(): void {
  if (document.getElementById(FONTFACES_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FONTFACES_STYLE_ID;
  style.textContent = buildFontFacesCss(chrome.runtime.getURL('dist/fonts'));
  (document.head || document.documentElement).appendChild(style);
}

function clearCssHighlights(): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
  const registry = (CSS as unknown as { highlights?: { delete: (k: string) => boolean } }).highlights;
  for (const name of HIGHLIGHT_NAMES) registry?.delete(name);
}

function removeBackButton(): void {
  document.getElementById(BACK_BTN_ID)?.remove();
}

function closeOverlay(): void {
  removeBackButton();
  activeShowOnPage = null;
  if (activeCleanup) {
    const cleanup = activeCleanup;
    activeCleanup = null;
    cleanup();
  }
  const existing = document.getElementById(OVERLAY_HOST_ID);
  existing?.remove();
  clearCssHighlights();
}

async function openOverlay(docId: string, startToken?: number): Promise<{ ok: boolean; error?: string }> {
  closeOverlay();

  const doc = await storageClient.getDocument(docId);
  if (!doc) {
    return { ok: false, error: `Document "${docId}" not found` };
  }

  await initSettingsStore();
  ensureFontFacesInjected();

  const host = document.createElement('div');
  host.id = OVERLAY_HOST_ID;
  host.style.cssText =
    'position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483646; display: block; margin: 0; padding: 0; border: none;';
  (document.documentElement || document.body).appendChild(host);

  const shadowRoot = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  // Same files, same order as the reader page (reader.tsx); tests/styles.test.ts checks it
  styleEl.textContent = [tokensCss, stagesCss, rsvpCss, shellCss, cardsCss, searchCss, settingsCss, feedbackCss].join('\n');
  shadowRoot.appendChild(styleEl);

  const mountEl = document.createElement('div');
  mountEl.style.cssText = 'width: 100%; height: 100%;';
  shadowRoot.appendChild(mountEl);

  const engine = new ReaderEngine();

  let fallbackIndex: number | undefined;
  try {
    const directSession = await storageClient.getSession(doc.id);
    if (!directSession && doc.meta.url) {
      const urlSession = await storageClient.getSessionByUrl(doc.meta.url);
      if (urlSession && urlSession.tokenIndex > 0) {
        fallbackIndex = urlSession.tokenIndex;
      }
    }
  } catch {
    // Ignore session lookup errors
  }

  await engine.loadDocument(doc, fallbackIndex);
  // "Read from here": start at the given word instead of the saved place
  if (typeof startToken === 'number' && startToken >= 0 && startToken < doc.tokens.length) {
    engine.seekToToken(startToken);
  }

  const handleClose = () => {
    closeOverlay();
  };

  // The reader is unmounted (not disposed) while the user looks at the real page,
  // so its keyboard handlers don't hijack the page; "Back" remounts it in place.
  const mountReader = () => {
    render(
      h(ReaderApp, {
        surface: 'overlay',
        rootNode: shadowRoot,
        engine,
        onClose: handleClose,
        onShowOnPage: (text: string) => {
          showPassageOnPage(text);
        },
      }),
      mountEl,
    );
  };

  const restoreReader = () => {
    removeBackButton();
    document.removeEventListener('keydown', onPageKey, true);
    host.style.display = 'block';
    mountReader();
  };

  const onPageKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      restoreReader();
    }
  };

  const showPassageOnPage = (text: string): boolean => {
    engine.pause();
    render(null, mountEl);
    clearCssHighlights();
    host.style.display = 'none';
    const found = revealTextInPage(text, OVERLAY_HOST_ID);

    removeBackButton();
    const btn = document.createElement('button');
    btn.id = BACK_BTN_ID;
    btn.type = 'button';
    btn.textContent = found ? '\u21A9 Back to Reader' : 'Passage not found \u00B7 \u21A9 Back to Reader';
    btn.style.cssText =
      'position:fixed;right:18px;bottom:18px;z-index:2147483646;padding:8px 14px;border-radius:999px;' +
      'border:1px solid #d9383a;background:#fff;color:#9c1f21;font:600 13px/1.2 system-ui,sans-serif;' +
      'box-shadow:0 6px 20px rgba(0,0,0,.18);cursor:pointer;';
    btn.addEventListener('click', restoreReader);
    (document.body || document.documentElement).appendChild(btn);
    document.addEventListener('keydown', onPageKey, true);
    return found;
  };
  activeShowOnPage = showPassageOnPage;

  activeCleanup = () => {
    document.removeEventListener('keydown', onPageKey, true);
    render(null, mountEl);
    engine.dispose();
    clearCssHighlights();
    host.remove();
  };

  mountReader();

  return { ok: true };
}

async function extractPage(onlySelection: boolean): Promise<{
  ok: boolean;
  docId?: string;
  url?: string;
  error?: string;
}> {
  const captured = captureLiveDom(document, { onlySelection });
  if (!captured) {
    return { ok: false };
  }

  const raw = ingestHtml(captured.html, {
    url: captured.url,
    title: captured.title,
    sourceType: captured.isSelection ? 'selection' : 'webpage',
    preExtractedFootnotes: captured.footnotes,
  });

  if (raw.blocks.length === 0) {
    return { ok: false };
  }

  const doc = assembleDocument(raw);
  await storageClient.saveDocument(doc);
  return { ok: true, docId: doc.id, url: doc.meta.url };
}

const winRecord = window as unknown as Record<string, unknown>;
if (!winRecord[CONTENT_LOADED_KEY]) {
  winRecord[CONTENT_LOADED_KEY] = true;

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'NOVA_EXTRACT_PAGE') {
      void extractPage(Boolean(message.onlySelection))
        .then((res) => sendResponse(res))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    if (message.type === 'NOVA_REVEAL_TEXT') {
      if (!sameDocumentUrl(location.href, message.url)) {
        sendResponse({ ok: false });
        return false;
      }
      const ok = activeShowOnPage
        ? activeShowOnPage(message.text)
        : revealTextInPage(message.text, OVERLAY_HOST_ID);
      sendResponse({ ok });
      return false;
    }

    if (message.type === 'NOVA_OPEN_OVERLAY') {
      void openOverlay(message.docId, message.startToken)
        .then((res) => sendResponse(res))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    return false;
  });
}
