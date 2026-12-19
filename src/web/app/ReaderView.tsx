/**
 * The web reader's reader view: one ReaderEngine + ReaderApp per opened document. Loaded
 * lazily by WebApp (`lazy.ts`), so the start screen paints without the reader's code.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ReaderEngine } from '../../engine/reader-engine';
import { fallbackNotice, resolvePlace, type ContinuePlace } from '../../shared/continue-link';
import type { NovaDocument, ReaderMode } from '../../shared/types';
import { storageClient } from '../../storage/storage-client';
import { ReaderApp } from '../../ui/ReaderApp';
import { openFile } from './open-input';
import { leaveForOriginal, textFragmentUrl } from './show-on-page';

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
export function ReaderView(props: {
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

