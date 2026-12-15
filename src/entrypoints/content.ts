import { h, render } from 'preact';
import { ReaderEngine } from '../engine/reader-engine';
import { assembleDocument } from '../ingestion/assemble';
import { captureLiveDom } from '../ingestion/dom-capture';
import { ingestHtml } from '../ingestion/html-ingestor';
import { buildFontFacesCss } from '../shared/font-faces';
import type { RuntimeMessage } from '../shared/types';
import { initSettingsStore } from '../storage/settings-store';
import { storageClient } from '../storage/storage-client';
import { ReaderApp } from '../ui/ReaderApp';
import shellCss from '../ui/styles/shell.css';
import stagesCss from '../ui/styles/stages.css';
import tokensCss from '../ui/styles/tokens.css';

const CONTENT_LOADED_KEY = '__NOVA_READER_CONTENT_LOADED__';
const OVERLAY_HOST_ID = 'nova-reader-overlay-host';
const FONTFACES_STYLE_ID = 'nova-reader-fontfaces';

let activeCleanup: (() => void) | null = null;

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
  registry?.delete('nova-active-word');
  registry?.delete('nova-active-sentence');
  registry?.delete('nova-user-highlights');
}

function closeOverlay(): void {
  if (activeCleanup) {
    const cleanup = activeCleanup;
    activeCleanup = null;
    cleanup();
  }
  const existing = document.getElementById(OVERLAY_HOST_ID);
  existing?.remove();
  clearCssHighlights();
}

async function openOverlay(docId: string): Promise<{ ok: boolean; error?: string }> {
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
  styleEl.textContent = `${tokensCss}\n${stagesCss}\n${shellCss}`;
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

  const handleClose = () => {
    closeOverlay();
  };

  activeCleanup = () => {
    render(null, mountEl);
    engine.dispose();
    clearCssHighlights();
    host.remove();
  };

  render(
    h(ReaderApp, {
      surface: 'overlay',
      rootNode: shadowRoot,
      engine,
      onClose: handleClose,
    }),
    mountEl,
  );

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

    if (message.type === 'NOVA_OPEN_OVERLAY') {
      void openOverlay(message.docId)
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
