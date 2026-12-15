import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '../ui/styles/tokens.css';
import '../ui/styles/shell.css';
import './popup.css';
import { ingestFileToDocument, ingestPasteToDocument } from '../ingestion/client-ingest';
import {
  DEFAULT_SETTINGS,
  resolveTheme,
  type FontFamilyChoice,
  type NovaSettings,
} from '../shared/settings';
import type {
  MediaPolicy,
  ReaderMode,
  ReaderSurface,
  ReadingSession,
  RuntimeMessage,
  ThemeChoice,
} from '../shared/types';
import {
  initSettingsStore,
  settingsSignal,
  updateSettings,
} from '../storage/settings-store';
import { storageClient } from '../storage/storage-client';
import { FileDropZone } from '../ui/FileDropZone';

type PopupTab = 'read' | 'paste' | 'settings';

type KeybindField =
  | 'keyPause'
  | 'keySlower'
  | 'keyFaster'
  | 'keyWordBack'
  | 'keyWordForward'
  | 'keyParagraphBack'
  | 'keyParagraphForward'
  | 'keyRewindSentence'
  | 'keyToggleMode'
  | 'keyBookmark'
  | 'keyToggleTts'
  | 'keyToggleTargetRamp'
  | 'keyToggleCitations';

const KEYBIND_LABELS: ReadonlyArray<{ field: KeybindField; label: string }> = [
  { field: 'keyPause', label: 'Play / Pause' },
  { field: 'keySlower', label: 'Slower WPM' },
  { field: 'keyFaster', label: 'Faster WPM' },
  { field: 'keyWordBack', label: 'Word Back' },
  { field: 'keyWordForward', label: 'Word Forward' },
  { field: 'keyParagraphBack', label: 'Paragraph Back' },
  { field: 'keyParagraphForward', label: 'Paragraph Forward' },
  { field: 'keyRewindSentence', label: 'Rewind Sentence' },
  { field: 'keyToggleMode', label: 'Cycle Mode' },
  { field: 'keyBookmark', label: 'Bookmark Sentence' },
  { field: 'keyToggleTts', label: 'Toggle TTS' },
  { field: 'keyToggleTargetRamp', label: 'Toggle Target Ramp' },
  { field: 'keyToggleCitations', label: 'Toggle Citations' },
];

const SURFACE_OPTIONS: ReadonlyArray<{ id: ReaderSurface; label: string }> = [
  { id: 'overlay', label: 'Overlay' },
  { id: 'window', label: 'Window' },
  { id: 'tab', label: 'Tab' },
  { id: 'sidepanel', label: 'Side Panel' },
];

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function formatKeyLabel(key: string): string {
  if (key === ' ') return 'Space';
  return key;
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

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function PopupApp() {
  const settings = settingsSignal.value;

  const [tab, setTab] = useState<PopupTab>('read');
  const [prefersDark, setPrefersDark] = useState<boolean>(getSystemPrefersDark);
  const [activeTab, setActiveTab] = useState<{ id?: number; windowId?: number } | null>(null);
  const [recentSessions, setRecentSessions] = useState<ReadingSession[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);

  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteHtml, setPasteHtml] = useState('');
  const [recordingKey, setRecordingKey] = useState<KeybindField | null>(null);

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
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      void chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
        if (t) {
          setActiveTab({ id: t.id, windowId: t.windowId });
        }
      });
    }
    void storageClient
      .getRecentSessions(4)
      .then((sessions) => setRecentSessions(sessions.slice(0, 4)))
      .catch(() => setRecentSessions([]));
  }, []);

  useEffect(() => {
    if (!recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingKey(null);
        return;
      }
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
        return;
      }
      updateSettings({ [recordingKey]: e.key } as Partial<NovaSettings>);
      setRecordingKey(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingKey]);

  const resolvedTheme = resolveTheme(settings.theme, prefersDark);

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

        const doc = await ingestPasteToDocument({
          html: html || undefined,
          text,
          title: 'Clipboard Paste',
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
        const doc = await ingestPasteToDocument({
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
        const doc = await ingestFileToDocument(file);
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
          onClick={() => setTab('read')}
        >
          Read
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'paste'}
          class={`nova-popup-tab${tab === 'paste' ? ' is-active' : ''}`}
          onClick={() => setTab('paste')}
        >
          Paste / File
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'settings'}
          class={`nova-popup-tab${tab === 'settings' ? ' is-active' : ''}`}
          onClick={() => setTab('settings')}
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

        {tab === 'read' && (
          <>
            <button
              type="button"
              class="nova-popup-primary-btn"
              disabled={busy}
              onClick={() => handleReadPage(settings.preferredSurface)}
            >
              {busy ? 'Opening…' : 'Read This Page'}
            </button>

            <div>
              <div class="nova-popup-section-label">Open In Surface</div>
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

            <button
              type="button"
              class="nova-popup-secondary-btn"
              disabled={busy}
              onClick={handlePasteClipboardAndRead}
            >
              Paste Clipboard & Read
            </button>

            <div>
              <div class="nova-popup-section-label">Recent Sessions</div>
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
          </>
        )}

        {tab === 'paste' && (
          <>
            <div>
              <div class="nova-popup-section-label">Paste Article or Markdown</div>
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
              <div class="nova-popup-section-label">Or Open Local File</div>
              <FileDropZone
                variant="card"
                onFilesSelected={handleFilesSelected}
                onError={(msg) => setStatus({ text: msg, isError: true })}
              />
            </div>
          </>
        )}

        {tab === 'settings' && (
          <>
            <div class="nova-settings-group">
              <div class="nova-popup-section-label">Surface & Mode</div>
              <div class="nova-settings-row">
                <label for="nova-pref-surface">Preferred Surface</label>
                <select
                  id="nova-pref-surface"
                  value={settings.preferredSurface}
                  onChange={(e) =>
                    updateSettings({
                      preferredSurface: (e.currentTarget as HTMLSelectElement).value as ReaderSurface,
                    })
                  }
                >
                  <option value="overlay">Overlay</option>
                  <option value="window">Window</option>
                  <option value="tab">Tab</option>
                  <option value="sidepanel">Side Panel</option>
                </select>
              </div>
              <div class="nova-settings-row">
                <label for="nova-def-mode">Default Mode</label>
                <select
                  id="nova-def-mode"
                  value={settings.defaultMode}
                  onChange={(e) =>
                    updateSettings({
                      defaultMode: (e.currentTarget as HTMLSelectElement).value as ReaderMode,
                    })
                  }
                >
                  <option value="rsvp">Focus RSVP</option>
                  <option value="guided">Guided Context</option>
                  <option value="split">Split View</option>
                  <option value="prose">Editorial Prose</option>
                </select>
              </div>
            </div>

            <div class="nova-settings-group">
              <div class="nova-popup-section-label">Speed & Pacing</div>
              <div class="nova-settings-row">
                <label for="nova-set-wpm">Base WPM</label>
                <input
                  id="nova-set-wpm"
                  type="number"
                  min={50}
                  max={1500}
                  step={10}
                  value={settings.wpm}
                  onInput={(e) =>
                    updateSettings({
                      wpm: clamp(Number((e.currentTarget as HTMLInputElement).value) || 310, 50, 1500),
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-step">WPM Step</label>
                <input
                  id="nova-set-step"
                  type="number"
                  min={1}
                  max={100}
                  step={5}
                  value={settings.wpmStep}
                  onInput={(e) =>
                    updateSettings({
                      wpmStep: clamp(Number((e.currentTarget as HTMLInputElement).value) || 10, 1, 100),
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-target">Target WPM (0 = off)</label>
                <input
                  id="nova-set-target"
                  type="number"
                  min={0}
                  max={1500}
                  step={10}
                  value={settings.targetWpm}
                  onInput={(e) =>
                    updateSettings({
                      targetWpm: clamp(Number((e.currentTarget as HTMLInputElement).value) || 0, 0, 1500),
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-ramp">Ramp Minutes</label>
                <input
                  id="nova-set-ramp"
                  type="number"
                  min={0.5}
                  max={60}
                  step={0.5}
                  value={settings.targetWpmRampMinutes}
                  onInput={(e) => {
                    const val = Number((e.currentTarget as HTMLInputElement).value);
                    if (Number.isFinite(val)) {
                      updateSettings({ targetWpmRampMinutes: clamp(val, 0.5, 60) });
                    }
                  }}
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-chunk">Chunk Size</label>
                <select
                  id="nova-set-chunk"
                  value={settings.chunkSize}
                  onChange={(e) =>
                    updateSettings({
                      chunkSize: Number((e.currentTarget as HTMLSelectElement).value) as 1 | 2 | 3,
                    })
                  }
                >
                  <option value={1}>1 Word</option>
                  <option value={2}>2 Words</option>
                  <option value={3}>3 Words</option>
                </select>
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-adaptive">Adaptive Pacing</label>
                <input
                  id="nova-set-adaptive"
                  type="checkbox"
                  checked={settings.adaptivePacing}
                  onChange={(e) =>
                    updateSettings({
                      adaptivePacing: (e.currentTarget as HTMLInputElement).checked,
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-citations">Skip Citations</label>
                <input
                  id="nova-set-citations"
                  type="checkbox"
                  checked={settings.skipCitations}
                  onChange={(e) =>
                    updateSettings({
                      skipCitations: (e.currentTarget as HTMLInputElement).checked,
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-body-progress" title="Progress, words and time left skip acknowledgements, references and appendices">
                  Progress: main text only
                </label>
                <input
                  id="nova-set-body-progress"
                  type="checkbox"
                  checked={settings.progressMainBodyOnly}
                  onChange={(e) =>
                    updateSettings({
                      progressMainBodyOnly: (e.currentTarget as HTMLInputElement).checked,
                    })
                  }
                />
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-cite-marker">Hidden citation marker</label>
                <select
                  id="nova-set-cite-marker"
                  value={settings.citationMarker}
                  onChange={(e) =>
                    updateSettings({
                      citationMarker: (e.currentTarget as HTMLSelectElement)
                        .value as NovaSettings['citationMarker'],
                    })
                  }
                >
                  <option value="quiet">° / + (quiet)</option>
                  <option value="src">[src] / [srcs]</option>
                  <option value="dagger">† / ‡</option>
                  <option value="asterisk">* / **</option>
                  <option value="dot">• / ••</option>
                </select>
              </div>
            </div>

            <div class="nova-settings-group">
              <div class="nova-popup-section-label">Media Policies</div>
              <div class="nova-settings-row">
                <label for="nova-pol-fig">Figures</label>
                <select
                  id="nova-pol-fig"
                  value={settings.figurePolicy}
                  onChange={(e) =>
                    updateSettings({
                      figurePolicy: (e.currentTarget as HTMLSelectElement).value as MediaPolicy,
                    })
                  }
                >
                  <option value="pause-card">Pause Card</option>
                  <option value="brief-prose">Brief Pause</option>
                  <option value="skip">Skip</option>
                </select>
              </div>
              <div class="nova-settings-row">
                <label for="nova-pol-code">Code & Math</label>
                <select
                  id="nova-pol-code"
                  value={settings.codePolicy}
                  onChange={(e) =>
                    updateSettings({
                      codePolicy: (e.currentTarget as HTMLSelectElement).value as MediaPolicy,
                    })
                  }
                >
                  <option value="pause-card">Pause Card</option>
                  <option value="brief-prose">Brief Pause</option>
                  <option value="skip">Skip</option>
                </select>
              </div>
              <div class="nova-settings-row">
                <label for="nova-pol-table">Tables</label>
                <select
                  id="nova-pol-table"
                  value={settings.tablePolicy}
                  onChange={(e) =>
                    updateSettings({
                      tablePolicy: (e.currentTarget as HTMLSelectElement).value as MediaPolicy,
                    })
                  }
                >
                  <option value="pause-card">Pause Card</option>
                  <option value="brief-prose">Brief Pause</option>
                  <option value="skip">Skip</option>
                </select>
              </div>
            </div>

            <div class="nova-settings-group">
              <div class="nova-popup-section-label">Appearance</div>
              <div class="nova-settings-row">
                <label for="nova-set-theme">Theme</label>
                <select
                  id="nova-set-theme"
                  value={settings.theme}
                  onChange={(e) =>
                    updateSettings({
                      theme: (e.currentTarget as HTMLSelectElement).value as ThemeChoice,
                    })
                  }
                >
                  <option value="system">System Auto</option>
                  <option value="light">Paper Light</option>
                  <option value="sepia">Warm Sepia</option>
                  <option value="dark">Charcoal Dark</option>
                  <option value="oled">OLED Black</option>
                </select>
              </div>
              <div class="nova-settings-row">
                <label for="nova-set-font">Font Family</label>
                <select
                  id="nova-set-font"
                  value={settings.fontFamily}
                  onChange={(e) =>
                    updateSettings({
                      fontFamily: (e.currentTarget as HTMLSelectElement).value as FontFamilyChoice,
                    })
                  }
                >
                  <option value="atkinson">Atkinson Hyperlegible</option>
                  <option value="literata">Literata Serif</option>
                  <option value="system">System Sans</option>
                  <option value="mono">JetBrains Mono</option>
                </select>
              </div>
            </div>

            <div class="nova-settings-group">
              <div class="nova-popup-section-label">Keybindings</div>
              {KEYBIND_LABELS.map(({ field, label }) => {
                const isRec = recordingKey === field;
                return (
                  <div key={field} class="nova-settings-row">
                    <span>{label}</span>
                    <button
                      type="button"
                      class={`nova-keybind-btn${isRec ? ' is-recording' : ''}`}
                      onClick={() => setRecordingKey(isRec ? null : field)}
                    >
                      {isRec ? 'Press key…' : formatKeyLabel(settings[field])}
                    </button>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              class="nova-reset-btn"
              onClick={() => updateSettings({ ...DEFAULT_SETTINGS })}
            >
              Reset Defaults
            </button>
          </>
        )}
      </main>
    </div>
  );
}

async function boot() {
  await initSettingsStore();
  const rootEl = document.getElementById('app');
  if (rootEl) {
    render(<PopupApp />, rootEl);
  }
}

void boot();
