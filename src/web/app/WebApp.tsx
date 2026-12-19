/**
 * The web reader: start screen <-> reader, routed by `#doc=<id>` so reload and the
 * browser's back button work. One ReaderEngine per opened document (disposed on leaving,
 * which saves the session).
 */
import { useCallback, useEffect, useState } from 'preact/hooks';
import { eventToChord, formatKey, keysFor, normalizeBinding } from '../../shared/keymap';
import type { ActionId } from '../../shared/actions';
import { MODE_LABELS } from '../../ui/settings/KeymapEditor';
import { THEMES } from '../../ui/settings/SimplePanel';
import type { StartCommand } from './StartCommands';
import { descriptorFor } from '../../shared/setting-descriptors';

const WPM_LIMITS = (() => {
  const c = descriptorFor('wpm')?.control;
  return c && (c.type === 'slider' || c.type === 'number') ? { min: c.min, max: c.max } : { min: 100, max: 1500 };
})();
const clampWpm = (v: number) => Math.min(WPM_LIMITS.max, Math.max(WPM_LIMITS.min, v));
import { resolveTheme } from '../../shared/settings';
import type { NovaDocument, ReaderMode, ReadingSession } from '../../shared/types';
import { NOVA_VERSION } from '../../shared/version';
import { keymapSignal, setActionKeys, setKeymap, settingsSaveError, settingsSignal, updateSettings } from '../../storage/settings-store';
import { storageClient } from '../../storage/storage-client';
import { summarizeStats, useReadingStats } from '../../ui/feedback/reading-stats';
import {
  advancedSettings,
  closedSettingGroups,
  loadSettingsUiState,
  setAdvancedSettings,
  setClosedSettingGroups,
} from '../../ui/settings/settings-ui-state';
import { asFetchableUrl, FetchPageError } from '../fetch/fetch-url';
import type { SharedInput } from '../share';
import type { ContinuePlace } from '../../shared/continue-link';
import { loadOpenInput, loadPanels, loadReaderView } from './lazy';
import { leadInfo, sessionLeftMs, sessionProgress, type LeadInfo } from './library';
import type { OpenResult } from './open-input';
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

/**
 * A lazily loaded module (`lazy.ts`) once `want` is true: null while it loads, then the module.
 * Already loaded (prefetched) modules come back on the first render, without a blank frame.
 */
function useLazy<T>(loader: (() => Promise<T>) & { loaded: () => T | null }, want: boolean): { mod: T | null; error: string | null } {
  const [, setTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const mod = loader.loaded();
  useEffect(() => {
    if (!want || mod) return;
    let alive = true;
    setError(null);
    loader().then(
      () => alive && setTick((t) => t + 1),
      (err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, [want, mod]);
  return { mod, error };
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
  const [panel, setPanel] = useState<'stats' | 'settings' | 'reading' | 'commands' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [library, reloadLibrary] = useLibrary(docId === null);
  const settings = settingsSignal.value;
  const dark = useSystemDark();
  const stored = useReadingStats();
  const reader = useLazy(loadReaderView, docId !== null);
  const panels = useLazy(loadPanels, panel !== null);
  const StatsView = panels.mod?.StatsView;
  const SettingsView = panels.mod?.SettingsView;
  const SimplePanel = panels.mod?.SimplePanel;
  const StartCommands = panels.mod?.StartCommands;
  const keymap = keymapSignal.value;
  /** The first key of an action as shown to the user ("Ctrl+K"), or '' */
  const keyLabel = (id: ActionId) => {
    const k = keysFor(id, keymap)[0];
    return k ? formatKey(k) : '';
  };
  /** The gear: the small Reading panel, or All settings straight away when "Always open these" is on */
  const showSettings = useCallback(() => setPanel(advancedSettings.value ? 'settings' : 'reading'), []);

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
      void run(isUrl ? 'Fetching…' : 'Reading…', isUrl, async () => (await loadOpenInput()).openInput(text, { title, onStatus: setBusy }), isUrl ? place : null);
    },
    [run],
  );

  const files = useCallback(
    (list: File[]) => {
      const file = list[0];
      if (file) void run(`Opening ${file.name}…`, false, async () => (await loadOpenInput()).openFile(file));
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

  // Ctrl/⌘+K (the command list) and Ctrl/⌘+, (All settings) on the start screen, with the user's keys
  useEffect(() => {
    if (docId !== null) return;
    const onKey = (e: KeyboardEvent) => {
      const chord = eventToChord(e);
      if (!chord) return;
      const is = (id: ActionId) => keysFor(id, keymap).some((k) => normalizeBinding(k) === chord);
      if (is('palette.open')) {
        e.preventDefault();
        setPanel((p) => (p === 'commands' ? null : 'commands'));
      } else if (is('settings.open')) {
        e.preventDefault();
        setPanel('settings');
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [docId, keymap]);

  if (docId !== null) {
    const ReaderView = reader.mod?.ReaderView;
    return (
      <>
        {ReaderView ? (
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
        ) : reader.error ? (
          <div class="nw-toast" role="status">
            Couldn't load the reader: {reader.error}
          </div>
        ) : null}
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

  const commands: StartCommand[] = [];
  const lead = library.lead;
  if (lead) {
    const s = lead.session;
    const mode = s.mode ?? 'prose';
    const alt = mode === 'prose' ? 'guided' : 'prose';
    commands.push(
      { id: 'continue', label: `Continue: ${s.title}`, detail: `${MODE_LABELS[mode]} · ${Math.round(lead.progress * 100)}%`, run: () => goToDoc(s.docId, mode) },
      { id: 'continue-alt', label: `Read in ${MODE_LABELS[alt]}: ${s.title}`, run: () => goToDoc(s.docId, alt) },
    );
  }
  commands.push(
    {
      id: 'open-file',
      label: 'Open a file…',
      detail: 'HTML, Markdown, TXT, PDF, EPUB',
      run: () => document.querySelector<HTMLInputElement>('.nw-root [data-testid="nw-file"]')?.click(),
    },
    {
      id: 'paste',
      label: 'Paste a link or text',
      keywords: 'url read new',
      run: () => requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.nw-root textarea')?.focus()),
    },
    ...THEMES.map((t) => ({
      id: `theme-${t.id}`,
      label: `Theme: ${t.label}`,
      detail: settings.theme === t.id ? 'Current' : undefined,
      keywords: 'theme colour color dark light mode appearance',
      run: () => updateSettings({ theme: t.id }),
    })),
    {
      id: 'faster',
      label: 'Faster',
      detail: `${settings.wpm} → ${clampWpm(settings.wpm + settings.wpmStep)} wpm`,
      keywords: 'speed wpm',
      run: () => updateSettings({ wpm: clampWpm(settings.wpm + settings.wpmStep) }),
    },
    {
      id: 'slower',
      label: 'Slower',
      detail: `${settings.wpm} → ${clampWpm(settings.wpm - settings.wpmStep)} wpm`,
      keywords: 'speed wpm',
      run: () => updateSettings({ wpm: clampWpm(settings.wpm - settings.wpmStep) }),
    },
    {
      id: 'citations',
      label: settings.skipCitations ? 'Show citations' : 'Hide citations',
      keywords: 'citations references',
      run: () => updateSettings({ skipCitations: !settings.skipCitations }),
    },
    { id: 'reading', label: 'Reading settings', detail: 'Speed, size, font, theme', run: () => setPanel('reading') },
    { id: 'all-settings', label: 'All settings', badge: keyLabel('settings.open'), run: () => setPanel('settings') },
    { id: 'stats', label: 'Reading stats', run: () => setPanel('stats') },
    ...library.sessions.slice(1).map((s) => ({
      id: `doc-${s.docId}`,
      label: s.title,
      detail: `${MODE_LABELS[s.mode ?? 'prose']} · ${Math.round(sessionProgress(s) * 100)}%`,
      run: () => goToDoc(s.docId, s.mode),
    })),
  );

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
          onShowSettings={showSettings}
          onShowCommands={() => setPanel('commands')}
          commandsLabel={keyLabel('palette.open') ? `Commands (${keyLabel('palette.open')})` : 'Commands'}
          onDismissError={() => setError(null)}
          quick={{ wpm: settings.wpm, wpmStep: settings.wpmStep, skipCitations: settings.skipCitations, theme: settings.theme }}
          onQuickChange={updateSettings}
        />
      ) : null}
      {panel && panels.error ? (
        <div class="nw-toast" role="status">
          Couldn't load that panel: {panels.error}
        </div>
      ) : null}
      {panel === 'stats' && StatsView ? (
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
      {panel === 'reading' && SimplePanel ? (
        <>
          <div class="nova-popover-backdrop" aria-hidden="true" onClick={() => setPanel(null)} />
          <section class="nova-popover nova-simple-popover nw-reading" role="dialog" aria-label="Reading settings">
            <header class="nova-simple-head">
              <h3>Reading</h3>
              <button type="button" class="nova-set-close" onClick={() => setPanel(null)} aria-label="Close settings">
                ×
              </button>
            </header>
            <SimplePanel
              settings={settings}
              onChange={updateSettings}
              advanced={advancedSettings.value}
              onAdvancedChange={setAdvancedSettings}
              onOpenAll={() => setPanel('settings')}
            />
          </section>
        </>
      ) : null}
      {panel === 'commands' && StartCommands ? <StartCommands commands={commands} onClose={() => setPanel(null)} /> : null}
      {panel === 'settings' && SettingsView ? (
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
