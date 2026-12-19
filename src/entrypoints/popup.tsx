import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '../ui/styles/tokens.css';
import '../ui/styles/shell.css';
import '../ui/styles/cards.css';
import '../ui/styles/search.css';
import '../ui/styles/settings.css';
import '../ui/styles/feedback.css';
import './popup.css';
import { resolveTheme } from '../shared/settings';
import type { ReaderSurface, ReadingSession, RuntimeMessage } from '../shared/types';
import { initSettingsStore, settingsSignal, updateSettings } from '../storage/settings-store';
import { SimplePanel } from '../ui/settings/SimplePanel';
import { advancedSettings, loadSettingsUiState, setAdvancedSettings } from '../ui/settings/settings-ui-state';
import { StatsView } from '../ui/feedback/StatsView';
import { storageClient } from '../storage/storage-client';
import { FileDropZone } from '../ui/FileDropZone';
import { pickContinueSession, sessionPercent, type ContinueCandidate } from './popup-continue-pick';
import type { PopupContinueView } from './popup-continue';

/** Extraction (Defuddle, Readability, EPUB) loads only when a file or paste is actually read */
const loadIngest = () => import('../ingestion/client-ingest');
/** "Continue on phone" (QR code, link, the document's words) loads after the popup has painted */
const loadContinue = () => import('./popup-continue');

type PopupTab = 'read' | 'paste' | 'settings';

const SURFACE_OPTIONS: ReadonlyArray<{ id: ReaderSurface; label: string }> = [
  { id: 'overlay', label: 'Overlay' },
  { id: 'window', label: 'Window' },
  { id: 'tab', label: 'Tab' },
  { id: 'sidepanel', label: 'Side panel' },
];

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function openSidePanelSynchronously(windowId: number | undefined): void {
  if (windowId !== undefined && typeof chrome !== 'undefined' && chrome.sidePanel?.open) {
    void chrome.sidePanel.open({ windowId }).catch(() => undefined);
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    void chrome.storage.local.set({
      novaSidePanelState: { status: 'loading', updatedAt: Date.now() },
    });
  }
}

async function extractTabWithRetry(tabId: number): Promise<{
  ok: boolean;
  docId?: string;
  error?: string;
}> {
  const msg: RuntimeMessage = { type: 'NOVA_EXTRACT_PAGE', onlySelection: false };
  try {
    const res = (await chrome.tabs.sendMessage(tabId, msg)) as
      | { ok: boolean; docId?: string; error?: string }
      | undefined;
    return res ?? { ok: false };
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['dist/content.js'],
    });
    const res = (await chrome.tabs.sendMessage(tabId, msg)) as
      | { ok: boolean; docId?: string; error?: string }
      | undefined;
    return res ?? { ok: false };
  }
}

/** All settings live on the options page (the popup is too small for them) */
function openOptionsPage(): void {
  if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
    void chrome.runtime.openOptionsPage();
  }
}

function PopupApp() {
  const settings = settingsSignal.value;

  const [tab, setTab] = useState<PopupTab>('read');
  const [prefersDark, setPrefersDark] = useState<boolean>(getSystemPrefersDark);
  const [activeTab, setActiveTab] = useState<{ id?: number; windowId?: number } | null>(null);
  const [recentSessions, setRecentSessions] = useState<ReadingSession[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);
  const [continueCand, setContinueCand] = useState<ContinueCandidate | null>(null);
  const [continueView, setContinueView] = useState<PopupContinueView | null>(null);
  const [continueOpen, setContinueOpen] = useState(false);

  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteHtml, setPasteHtml] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
      setPrefersDark(mq.matches);
      mq.addEventListener?.('change', onChange);
      return () => mq.removeEventListener?.('change', onChange);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const tabP: Promise<chrome.tabs.Tab | undefined> =
      typeof chrome !== 'undefined' && chrome.tabs?.query
        ? chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
            if (t) {
              setActiveTab({ id: t.id, windowId: t.windowId });
            }
            return t;
          }, () => undefined)
        : Promise.resolve(undefined);
    const recentP = storageClient
      .getRecentSessions(4)
      .then((sessions) => sessions.slice(0, 4))
      .catch(() => [] as ReadingSession[]);
    void recentP.then(setRecentSessions);

    // "Continue on phone": the active tab's document, else the last one read
    void Promise.all([tabP, recentP]).then(async ([t, recent]) => {
      const cand = await pickContinueSession({
        tabUrl: t?.url,
        extensionOrigin: typeof location !== 'undefined' ? location.origin : undefined,
        recent,
        getSession: storageClient.getSession,
        getSessionByUrl: storageClient.getSessionByUrl,
      });
      if (cancelled || !cand) return;
      setContinueCand(cand);
      const view = await (await loadContinue()).loadPopupContinue(cand.session);
      if (!cancelled) setContinueView(view);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);


  const resolvedTheme = resolveTheme(settings.theme, prefersDark, settings.customThemeBg);

  const launchDocId = async (docId: string, surface: ReaderSurface, sidePanelAlreadyOpen = false) => {
    if (surface === 'sidepanel') {
      if (!sidePanelAlreadyOpen) {
        openSidePanelSynchronously(activeTab?.windowId);
      }
      await chrome.storage.local.set({
        novaSidePanelState: { status: 'ready', docId, updatedAt: Date.now() },
      });
      window.close();
      return;
    }

    await chrome.runtime.sendMessage({
      type: 'NOVA_LAUNCH_DOC',
      docId,
      surface,
    } satisfies RuntimeMessage);
    window.close();
  };

  const handleReadPage = (surface: ReaderSurface) => {
    if (busy) return;
    const isSidePanel = surface === 'sidepanel';
    if (isSidePanel) {
      // Synchronous call BEFORE any await to preserve transient user gesture
      openSidePanelSynchronously(activeTab?.windowId);
    }

    setBusy(true);
    setStatus(null);

    void (async () => {
      try {
        let tabId = activeTab?.id;
        if (tabId === undefined) {
          const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
          tabId = current?.id;
        }
        if (tabId === undefined) {
          throw new Error('No active browser tab found.');
        }

        const extracted = await extractTabWithRetry(tabId);
        if (!extracted.ok || !extracted.docId) {
          throw new Error(extracted.error || 'Could not extract readable content from this page.');
        }

        await launchDocId(extracted.docId, surface, isSidePanel);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isSidePanel && typeof chrome !== 'undefined' && chrome.storage?.local) {
          void chrome.storage.local.set({
            novaSidePanelState: { status: 'error', error: message, updatedAt: Date.now() },
          });
        }
        setStatus({ text: message, isError: true });
      } finally {
        setBusy(false);
      }
    })();
  };

  const handlePasteClipboardAndRead = () => {
    if (busy) return;
    const surface = settings.preferredSurface;
    const isSidePanel = surface === 'sidepanel';
    if (isSidePanel) {
      openSidePanelSynchronously(activeTab?.windowId);
    }

    setBusy(true);
    setStatus(null);

    void (async () => {
      try {
        let html = '';
        let text = '';

        if (navigator.clipboard?.read) {
          try {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (!html && item.types.includes('text/html')) {
                const blob = await item.getType('text/html');
                html = await blob.text();
              }
              if (!text && item.types.includes('text/plain')) {
                const blob = await item.getType('text/plain');
                text = await blob.text();
              }
            }
          } catch {
            // Fall through to readText
          }
        }

        if (!text && navigator.clipboard?.readText) {
          text = await navigator.clipboard.readText();
        }

        if (!text.trim() && !html.trim()) {
          throw new Error('Clipboard is empty.');
        }

        const doc = await (await loadIngest()).ingestPasteToDocument({
          html: html || undefined,
          text,
          title: 'Clipboard paste',
        });
        await storageClient.saveDocument(doc);
        await launchDocId(doc.id, surface, isSidePanel);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isSidePanel && typeof chrome !== 'undefined' && chrome.storage?.local) {
          void chrome.storage.local.set({
            novaSidePanelState: { status: 'error', error: message, updatedAt: Date.now() },
          });
        }
        setStatus({ text: message, isError: true });
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleResumeSession = (session: ReadingSession) => {
    if (busy) return;
    const surface = settings.preferredSurface;
    const isSidePanel = surface === 'sidepanel';
    if (isSidePanel) {
      openSidePanelSynchronously(activeTab?.windowId);
    }

    setBusy(true);
    void launchDocId(session.docId, surface, isSidePanel).catch((err) => {
      setStatus({
        text: err instanceof Error ? err.message : 'Failed to open session.',
        isError: true,
      });
      setBusy(false);
    });
  };

  const handleReadPastedForm = () => {
    if (busy) return;
    if (!pasteText.trim() && !pasteHtml.trim()) {
      setStatus({ text: 'Paste or enter some text first.', isError: true });
      return;
    }

    const surface = settings.preferredSurface;
    const isSidePanel = surface === 'sidepanel';
    if (isSidePanel) {
      openSidePanelSynchronously(activeTab?.windowId);
    }

    setBusy(true);
    setStatus(null);
    void (async () => {
      try {
        const doc = await (await loadIngest()).ingestPasteToDocument({
          html: pasteHtml || undefined,
          text: pasteText,
          title: pasteTitle.trim() || undefined,
        });
        await storageClient.saveDocument(doc);
        await launchDocId(doc.id, surface, isSidePanel);
      } catch (err) {
        setStatus({
          text: err instanceof Error ? err.message : 'Failed to process pasted text.',
          isError: true,
        });
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleFilesSelected = (files: FileList) => {
    const file = files[0];
    if (!file || busy) return;

    const surface = settings.preferredSurface;
    const isSidePanel = surface === 'sidepanel';
    if (isSidePanel) {
      openSidePanelSynchronously(activeTab?.windowId);
    }

    setBusy(true);
    setStatus({ text: `Importing ${file.name}…` });
    void (async () => {
      try {
        const doc = await (await loadIngest()).ingestFileToDocument(file);
        await storageClient.saveDocument(doc);
        await launchDocId(doc.id, surface, isSidePanel);
      } catch (err) {
        const message = err instanceof Error ? err.message : `Failed to import "${file.name}".`;
        if (isSidePanel && typeof chrome !== 'undefined' && chrome.storage?.local) {
          void chrome.storage.local.set({
            novaSidePanelState: { status: 'error', error: message, updatedAt: Date.now() },
          });
        }
        setStatus({ text: message, isError: true });
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div class="nova-popup-root" data-nova-theme={resolvedTheme}>
      <header class="nova-popup-header">
        <div class="nova-popup-brand">
          <span class="nova-popup-brand-dot" aria-hidden="true" />
          <span>Nova Reader</span>
        </div>
        <span class="nova-popup-version">
          v{typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : ''}
        </span>
      </header>

      <nav class="nova-popup-tabs" role="tablist" aria-label="Popup sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'read'}
          class={`nova-popup-tab${tab === 'read' ? ' is-active' : ''}`}
          onClick={() => {
            setContinueOpen(false);
            setTab('read');
          }}
        >
          Read
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'paste'}
          class={`nova-popup-tab${tab === 'paste' ? ' is-active' : ''}`}
          onClick={() => {
            setContinueOpen(false);
            setTab('paste');
          }}
        >
          Paste / File
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          class={`nova-popup-tab${tab === 'settings' ? ' is-active' : ''}`}
          onClick={() => {
            setContinueOpen(false);
            setTab('settings');
          }}
        >
          Settings
        </button>
      </nav>

      <main class="nova-popup-body">
        {status && (
          <div
            class={`nova-popup-status${status.isError ? ' is-error' : ''}`}
            role={status.isError ? 'alert' : 'status'}
          >
            {status.text}
          </div>
        )}

        {tab === 'read' && continueOpen && (
          <PopupContinueSlot view={continueView} onBack={() => setContinueOpen(false)} />
        )}

        {tab === 'read' && !continueOpen && (
          <>
            <button
              type="button"
              class="nova-popup-primary-btn"
              disabled={busy}
              onClick={() => handleReadPage(settings.preferredSurface)}
            >
              {busy ? 'Opening…' : 'Read this page'}
            </button>

            <div>
              <div class="nova-popup-section-label">Open in</div>
              <div class="nova-surface-grid">
                {SURFACE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    class={`nova-surface-btn${settings.preferredSurface === opt.id ? ' is-preferred' : ''}`}
                    onClick={() => handleReadPage(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {continueCand ? (
              <ContinueRow
                cand={continueCand}
                view={continueView}
                onOpen={() => {
                  setStatus(null);
                  setContinueOpen(true);
                }}
              />
            ) : null}

            <button
              type="button"
              class="nova-popup-secondary-btn"
              disabled={busy}
              onClick={handlePasteClipboardAndRead}
            >
              Paste clipboard & read
            </button>

            <div>
              <div class="nova-popup-section-label">Recent</div>
              {recentSessions.length === 0 ? (
                <div class="nova-recent-empty">No recent reading sessions yet.</div>
              ) : (
                <div class="nova-recent-list">
                  {recentSessions.map((session) => {
                    const pct =
                      session.totalTokens > 0
                        ? Math.min(
                            100,
                            Math.round(((session.tokenIndex + 1) / session.totalTokens) * 100),
                          )
                        : 0;
                    return (
                      <button
                        key={session.docId}
                        type="button"
                        class="nova-recent-item"
                        onClick={() => handleResumeSession(session)}
                        title={session.title}
                      >
                        <span class="nova-recent-title">{session.title || 'Untitled'}</span>
                        <span class="nova-recent-pct">{pct}%</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <StatsView width={300} />
          </>
        )}

        {tab === 'paste' && (
          <>
            <div>
              <div class="nova-popup-section-label">Paste article or Markdown</div>
              <input
                type="text"
                class="nova-paste-title-input"
                placeholder="Optional title…"
                value={pasteTitle}
                onInput={(e) => setPasteTitle((e.currentTarget as HTMLInputElement).value)}
                style={{ marginBottom: '6px' }}
              />
              <textarea
                class="nova-paste-textarea"
                placeholder="Paste rich HTML or Markdown/plain text here…"
                value={pasteText}
                onInput={(e) => {
                  setPasteText((e.currentTarget as HTMLTextAreaElement).value);
                  setPasteHtml('');
                }}
                onPaste={(e) => {
                  const html = e.clipboardData?.getData('text/html') ?? '';
                  const plain = e.clipboardData?.getData('text/plain') ?? '';
                  if (html) {
                    setPasteHtml(html);
                  }
                  if (plain && !pasteText) {
                    // Let default paste populate textarea, or ensure state syncs
                    setTimeout(() => {
                      setPasteText((prev) => prev || plain);
                    }, 0);
                  }
                }}
              />
              {pasteHtml && (
                <div class="nova-paste-hint">Rich HTML formatting captured from clipboard.</div>
              )}
            </div>

            <button
              type="button"
              class="nova-popup-primary-btn"
              disabled={busy}
              onClick={handleReadPastedForm}
            >
              Read Pasted Text
            </button>

            <div class="nova-popup-dropzone-wrap">
              <div class="nova-popup-section-label">Or open a local file</div>
              <FileDropZone
                variant="card"
                onFilesSelected={handleFilesSelected}
                onError={(msg) => setStatus({ text: msg, isError: true })}
              />
            </div>
          </>
        )}

        {tab === 'settings' && (
          <div class="nova-popup-simple">
            <SimplePanel
              settings={settings}
              onChange={updateSettings}
              advanced={advancedSettings.value}
              onAdvancedChange={setAdvancedSettings}
              onOpenAll={openOptionsPage}
            />
          </div>
        )}
      </main>
    </div>
  );
}

const PhoneGlyph = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect width="12" height="19" x="6" y="2.5" rx="2" />
    <path d="M11 18.5h2" />
  </svg>
);

/** The Read tab's row: "Continue on phone  <section> · <percent>" (disabled where a phone can't open it) */
function ContinueRow({ cand, view, onOpen }: { cand: ContinueCandidate; view: PopupContinueView | null; onOpen: () => void }) {
  const off = view !== null && view.off !== null;
  const detail = view === null ? `${sessionPercent(cand.session)} %` : view.off !== null ? view.short : view.label;
  const title = view !== null && view.off !== null ? view.off : `${cand.session.title || 'Untitled'}: a QR code and link that open it on your phone`;
  return (
    <button
      type="button"
      class="nova-popup-continue-row"
      disabled={off}
      title={title}
      data-source={cand.source}
      onClick={onOpen}
    >
      {PhoneGlyph}
      <span class="nova-popup-continue-row-label">Continue on phone</span>
      <span class="nova-popup-continue-row-detail">{detail}</span>
    </button>
  );
}

/** The card's module loads with the row's label; until then (rarely seen) the card says Loading */
function PopupContinueSlot({ view, onBack }: { view: PopupContinueView | null; onBack: () => void }) {
  const [mod, setMod] = useState<typeof import('./popup-continue') | null>(null);
  useEffect(() => {
    let live = true;
    void loadContinue().then((m) => live && setMod(m));
    return () => {
      live = false;
    };
  }, []);
  if (!mod) return null;
  return <mod.PopupContinueCard view={view} onBack={onBack} />;
}

async function boot() {
  await initSettingsStore();
  loadSettingsUiState();
  const rootEl = document.getElementById('app');
  if (rootEl) {
    render(<PopupApp />, rootEl);
  }
}

void boot();
