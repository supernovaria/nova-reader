/**
 * The web reader: start screen <-> reader, routed by `#doc=<id>` so reload and the
 * browser's back button work. One ReaderEngine per opened document (disposed on leaving,
 * which saves the session).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ReaderEngine } from '../../engine/reader-engine';
import { resolveTheme } from '../../shared/settings';
import type { NovaDocument, ReaderMode, ReadingSession } from '../../shared/types';
import { NOVA_VERSION } from '../../shared/version';
import { keymapSignal, setActionKeys, setKeymap, settingsSaveError, settingsSignal, updateSettings } from '../../storage/settings-store';
import { storageClient } from '../../storage/storage-client';
import { summarizeStats, useReadingStats } from '../../ui/feedback/reading-stats';
import { StatsView } from '../../ui/feedback/StatsView';
import { ReaderApp } from '../../ui/ReaderApp';
import {
  advancedSettings,
  closedSettingGroups,
  loadSettingsUiState,
  setAdvancedSettings,
  setClosedSettingGroups,
} from '../../ui/settings/settings-ui-state';
import { SettingsView } from '../../ui/settings/SettingsView';
import { asFetchableUrl, FetchPageError } from '../fetch/fetch-url';
import type { SharedInput } from '../share';
import { fallbackNotice, resolvePlace, type ContinuePlace } from '../../shared/continue-link';
import { leadInfo, sessionLeftMs, sessionProgress, type LeadInfo } from './library';
import { openFile, openInput, type OpenResult } from './open-input';
import { leaveForOriginal, textFragmentUrl } from './show-on-page';
import { Icons, StartScreen, type StartError, type StartItem } from './StartScreen';

export function docIdFromHash(hash: string): string | null {
  const m = /(?:^#|&)doc=([^&]+)/.exec(hash);
  return m ? decodeURIComponent(m[1]) : null;
}

function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return dark;
}

let persistAsked = false;
/** Ask once for persistent storage, after the first saved document (Firefox shows a prompt) */
function askPersist(): void {
  if (persistAsked) return;
  persistAsked = true;
  const s = (navigator as Navigator & { storage?: StorageManager }).storage;
  void s?.persisted?.().then((yes) => (yes ? undefined : s.persist?.())).catch(() => undefined);
}

function errorFor(err: unknown, wasUrl: boolean): StartError {
  if (err instanceof FetchPageError) {
    return {
      title: `${err.message}.`,
      detail: 'The site may block reading from other pages, or the public proxies are down. You can copy the article text and paste it here instead.',
      attempts: err.attempts.map((a) => `${a.route}: ${a.error}`),
      pasteInstead: true,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { title: wasUrl ? "Couldn't read that page." : "Couldn't read that.", detail: msg, pasteInstead: wasUrl };
}

/** A quiet, dismissible notice when settings could not be saved (they stay pending and retry on the next change) */
export function SaveNotice() {
  const error = settingsSaveError.value;
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!error || dismissed === error) return null;
  return (
    <div class="nw-toast nw-save-notice" role="status">
      <span>Couldn't save settings: {error}</span>
      <button type="button" class="nw-ib" aria-label="Dismiss" onClick={() => setDismissed(error)}>
        {Icons.x}
      </button>
    </div>
  );
}

/** How long the "Opened near …" notice stays */
const LANDING_NOTICE_MS = 6000;

/**
 * This browser's own saved place in `doc`, if any: its session, or one saved for the same
 * address with the same token count (a session for another extraction would point elsewhere)
 */
async function ownSavedIndex(doc: NovaDocument): Promise<number | undefined> {
  let session = await storageClient.getSession(doc.id).catch(() => undefined);
  if (!session && doc.meta.url) {
    const byUrl = await storageClient.getSessionByUrl(doc.meta.url).catch(() => undefined);
    if (byUrl && byUrl.totalTokens === doc.tokens.length) session = byUrl;
  }
  if (!session || session.tokenIndex <= 0 || session.tokenIndex >= doc.tokens.length) return undefined;
  return session.tokenIndex;
}

/**
 * Opened from a "Continue on phone" link: find the place, land on it in Reader, and offer
 * this phone's own saved place (if it had one elsewhere) as Go back. Returns the notice to
 * show when only the percent could be used.
 */
export async function landAtPlace(engine: ReaderEngine, doc: NovaDocument, place: ContinuePlace): Promise<string | null> {
  const saved = await ownSavedIndex(doc);
  const found = resolvePlace(doc, place);
  await engine.loadDocument(doc, found.token);
  const sentenceOf = (i: number) => doc.tokens[i]?.sentenceId;
  const backTo = saved !== undefined && sentenceOf(saved) !== sentenceOf(found.token) ? saved : undefined;
  engine.landAt(found.token, { endToken: found.endToken, backTo });
  return found.how === 'fallback' ? fallbackNotice(place) : null;
}

/** The reader for one document */
function ReaderView(props: {
  docId: string;
  mode?: ReaderMode;
  /** Opened from a "Continue on phone" link: the place to land on (used once) */
  landing?: ContinuePlace;
  onLanded?: () => void;
  onLibrary: () => void;
  onOpened: (doc: NovaDocument) => void;
  onMissing: () => void;
}) {
  const engine = useMemo(() => new ReaderEngine(), []);
  const [status, setStatus] = useState<string | null>(null);
  /** The document and its saved place are in: only then may leaving write the session */
  const loadedRef = useRef(false);

  useEffect(() => () => engine.dispose(), [engine]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const doc = await storageClient.getDocument(props.docId).catch(() => undefined);
      if (cancelled) return;
      if (!doc) {
        props.onMissing();
        return;
      }
      document.title = `${doc.meta.title} — Nova Reader`;
      const landing = props.landing;
      if (landing) {
        props.onLanded?.();
        const notice = await landAtPlace(engine, doc, landing);
        if (!cancelled) loadedRef.current = true;
        if (!cancelled && notice) {
          setStatus(notice);
          setTimeout(() => setStatus((s) => (s === notice ? null : s)), LANDING_NOTICE_MS);
        }
        return;
      }
      await engine.loadDocument(doc);
      if (!cancelled) loadedRef.current = true;
      if (!cancelled && props.mode && engine.mode.value !== props.mode) engine.setMode(props.mode);
    })();
    return () => {
      cancelled = true;
    };
  }, [engine, props.docId]);

  const onFilesSelected = (files: FileList) => {
    const file = files[0];
    if (!file) return;
    setStatus(`Opening ${file.name}…`);
    openFile(file)
      .then(({ doc }) => {
        setStatus(null);
        props.onOpened(doc);
      })
      .catch((err: unknown) => setStatus(err instanceof Error ? err.message : String(err)));
  };

  // Same tab (Back returns here): pause and save the place first, the page then unloads
  const onShowOnPage = (text: string) => {
    const url = engine.doc.value?.meta.url;
    if (!url) return;
    engine.pause();
    void leaveForOriginal(textFragmentUrl(url, text), () => (loadedRef.current ? engine.saveSessionNow() : Promise.resolve()));
  };

  // Leaving or hiding the tab any other way also writes the place at once
  useEffect(() => {
    const save = () => {
      if (loadedRef.current) void engine.saveSessionNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save();
    };
    addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [engine]);

  return (
    <>
      <ReaderApp engine={engine} rootNode={document} surface="tab" onClose={props.onLibrary} onFilesSelected={onFilesSelected} onShowOnPage={onShowOnPage} />
      {status ? (
        <div class="nw-toast" role="status">
          {status}
        </div>
      ) : null}
    </>
  );
}

interface LibraryState {
  sessions: ReadingSession[];
  lead: (StartItem & { info: LeadInfo | null }) | null;
  loaded: boolean;
}

function useLibrary(active: boolean): [LibraryState, () => void] {
  const [state, setState] = useState<LibraryState>({ sessions: [], lead: null, loaded: false });
  const [tick, setTick] = useState(0);
  const settings = settingsSignal.value;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void (async () => {
      const sessions = await storageClient.getRecentSessions().catch(() => [] as ReadingSession[]);
      let lead: LibraryState['lead'] = null;
      const first = sessions[0];
      if (first) {
        const doc = await storageClient.getDocument(first.docId).catch(() => undefined);
        const info = doc ? leadInfo(doc, first, settings.wpm, settings.progressMainBodyOnly) : null;
        lead = {
          session: first,
          info,
          progress: info ? info.progress : sessionProgress(first),
          leftMs: info ? info.leftMs : sessionLeftMs(first, settings.wpm),
        };
      }
      if (alive) setState({ sessions, lead, loaded: true });
    })();
    return () => {
      alive = false;
    };
  }, [active, tick, settings.wpm, settings.progressMainBodyOnly]);
  return [state, () => setTick((t) => t + 1)];
}

export interface WebAppProps {
  /** From the share target (already parsed on load) */
  shared?: SharedInput | null;
  /** "Continue on phone": where to open the shared page (from the hash, already parsed) */
  place?: ContinuePlace | null;
}

export function WebApp(props: WebAppProps) {
  const [docId, setDocId] = useState<string | null>(() => docIdFromHash(location.hash));
  /** The shared page opened from a "Continue on phone" link, and the place to land on */
  const [landing, setLanding] = useState<{ docId: string; place: ContinuePlace } | null>(null);
  const [openMode, setOpenMode] = useState<ReaderMode | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<StartError | null>(null);
  const [panel, setPanel] = useState<'stats' | 'settings' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [library, reloadLibrary] = useLibrary(docId === null);
  const settings = settingsSignal.value;
  const dark = useSystemDark();
  const stored = useReadingStats();

  useEffect(() => loadSettingsUiState(), []);

  // Browser back / forward and hand-edited hashes
  useEffect(() => {
    const sync = () => {
      setDocId(docIdFromHash(location.hash));
      setOpenMode(undefined);
    };
    addEventListener('popstate', sync);
    addEventListener('hashchange', sync);
    return () => {
      removeEventListener('popstate', sync);
      removeEventListener('hashchange', sync);
    };
  }, []);

  useEffect(() => {
    if (docId === null) document.title = 'Nova Reader';
  }, [docId]);

  const goToDoc = useCallback((id: string, mode?: ReaderMode) => {
    history.pushState({ nova: 'doc' }, '', `${location.pathname}${location.search}#doc=${encodeURIComponent(id)}`);
    setOpenMode(mode);
    setDocId(id);
    setPanel(null);
  }, []);

  const goToLibrary = useCallback(() => {
    // Opened from the start screen in this tab: step back so Back/Forward stay natural
    if ((history.state as { nova?: string } | null)?.nova === 'doc') {
      history.back();
    } else {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      setDocId(null);
    }
  }, []);

  const opened = useCallback(
    async (doc: NovaDocument, place?: ContinuePlace | null) => {
      await storageClient.saveDocument(doc);
      askPersist();
      setLanding(place ? { docId: doc.id, place } : null);
      goToDoc(doc.id);
    },
    [goToDoc],
  );

  const run = useCallback(
    async (label: string, wasUrl: boolean, job: () => Promise<OpenResult>, place?: ContinuePlace | null) => {
      setError(null);
      setBusy(label);
      try {
        const { doc, route } = await job();
        if (route) console.info(`[nova] fetched via ${route}`);
        await opened(doc, place);
      } catch (err) {
        setError(errorFor(err, wasUrl));
      } finally {
        setBusy(null);
      }
    },
    [opened],
  );

  const submit = useCallback(
    (text: string, title?: string, place?: ContinuePlace | null) => {
      const isUrl = asFetchableUrl(text) !== null;
      void run(isUrl ? 'Fetching…' : 'Reading…', isUrl, () => openInput(text, { title, onStatus: setBusy }), isUrl ? place : null);
    },
    [run],
  );

  const files = useCallback(
    (list: File[]) => {
      const file = list[0];
      if (file) void run(`Opening ${file.name}…`, false, () => openFile(file));
    },
    [run],
  );

  // Share target / `?url=` links open straight away (a share and a deep link look the same;
  // safety rests on safe-url and the CSP, not on a confirm)
  useEffect(() => {
    const shared = props.shared;
    if (shared) submit(shared.input, shared.title, props.place);
  }, []);

  // Drop a file anywhere on the start screen
  useEffect(() => {
    if (docId !== null) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      files(e.dataTransfer ? [...e.dataTransfer.files] : []);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', over);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', over);
      removeEventListener('drop', drop);
    };
  }, [docId, files]);

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPanel(null);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [panel]);

  if (docId !== null) {
    return (
      <>
        <ReaderView
          key={docId}
          docId={docId}
          mode={openMode}
          landing={landing?.docId === docId ? landing.place : undefined}
          onLanded={() => setLanding(null)}
          onLibrary={goToLibrary}
          onOpened={(doc) => void opened(doc)}
          onMissing={() => {
            history.replaceState(null, '', `${location.pathname}${location.search}`);
            setDocId(null);
            setError({ title: 'That document is no longer stored in this browser.', detail: 'Open it again from its link or file.' });
          }}
        />
        <SaveNotice />
      </>
    );
  }

  const summary = summarizeStats(stored);
  const lastWpm = [...summary.weeklyWpm].reverse().find((v) => v > 0) ?? 0;
  const others: StartItem[] = library.sessions.slice(1).map((s) => ({
    session: s,
    progress: sessionProgress(s),
    leftMs: sessionLeftMs(s, settings.wpm),
  }));
  const theme = resolveTheme(settings.theme, dark, settings.customThemeBg);

  return (
    <div class="nw-root nova-options-root" data-nova-theme={theme}>
      {library.loaded ? (
        <StartScreen
          version={NOVA_VERSION}
          lead={library.lead}
          others={others}
          busy={busy}
          error={error}
          stats={{ today: summary.today, week: summary.week, wpm: Math.round(lastWpm) }}
          onSubmit={(t) => submit(t)}
          onFiles={files}
          onOpen={(s, mode) => goToDoc(s.docId, mode)}
          onDelete={(id) => {
            void storageClient
              .deleteDocument(id)
              .catch(() => undefined)
              .then(reloadLibrary);
          }}
          onShowStats={() => setPanel('stats')}
          onShowSettings={() => setPanel('settings')}
          onDismissError={() => setError(null)}
          quick={{ wpm: settings.wpm, wpmStep: settings.wpmStep, skipCitations: settings.skipCitations }}
          onQuickChange={updateSettings}
        />
      ) : null}
      {panel === 'stats' ? (
        <div class="nw-layer">
          <div class="nw-backdrop" aria-hidden="true" onClick={() => setPanel(null)} />
          <div class="nw-panel" role="dialog" aria-modal="true" aria-label="Reading stats">
            <div class="nw-panel-h">
              <h2>Reading stats</h2>
              <button type="button" class="nw-ib" aria-label="Close" onClick={() => setPanel(null)}>
                {Icons.x}
              </button>
            </div>
            <StatsView width={380} />
          </div>
        </div>
      ) : null}
      {panel === 'settings' ? (
        <div class="nova-allset-layer nw-layer">
          <div class="nova-allset-backdrop" aria-hidden="true" onClick={() => setPanel(null)} />
          <div class="nova-allset-sheet" role="dialog" aria-modal="true" aria-label="All settings">
            <SettingsView
              variant="sheet"
              settings={settings}
              keymap={keymapSignal.value}
              onChange={updateSettings}
              onSetKeys={setActionKeys}
              onResetKeys={() => setKeymap({})}
              closedGroups={closedSettingGroups.value}
              onClosedGroupsChange={setClosedSettingGroups}
              advanced={advancedSettings.value}
              onAdvancedChange={setAdvancedSettings}
              onClose={() => setPanel(null)}
              focusGroup={null}
            />
          </div>
        </div>
      ) : null}
      {dragging ? <div class="nw-drop">Drop to read</div> : null}
      <SaveNotice />
    </div>
  );
}
