import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '../ui/styles/tokens.css';
import '../ui/styles/stages.css';
import '../ui/styles/rsvp.css';
import '../ui/styles/shell.css';
import '../ui/styles/cards.css';
import '../ui/styles/search.css';
import '../ui/styles/settings.css';
import '../ui/styles/feedback.css';
import { ReaderEngine } from '../engine/reader-engine';
import type { NovaDocument, ReaderSurface } from '../shared/types';
import { initSettingsStore } from '../storage/settings-store';
import { takePendingPlay } from '../storage/pending-play';
import { storageClient } from '../storage/storage-client';
import { ReaderApp } from '../ui/ReaderApp';

/** Extraction (Defuddle, Readability, EPUB) loads only when a file or paste is actually read */
const loadIngest = () => import('../ingestion/client-ingest');

async function loadDocIntoEngine(engine: ReaderEngine, doc: NovaDocument): Promise<void> {
  document.title = `${doc.meta.title} — Nova Reader`;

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
  // "Read from here": start playing in the mode the launch saved with the session
  if (await takePendingPlay(doc.id).catch(() => false)) engine.play();
}

function ReaderPage(props: { engine: ReaderEngine; surface: ReaderSurface; initialDocId: string | null }) {
  const { engine, surface, initialDocId } = props;
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!initialDocId) return;
    let cancelled = false;
    void (async () => {
      try {
        const doc = await storageClient.getDocument(initialDocId);
        if (cancelled) return;
        if (doc) {
          await loadDocIntoEngine(engine, doc);
        } else {
          setStatusMsg('Document not found in local storage. Drop a file to read.');
        }
      } catch (err) {
        if (!cancelled) {
          setStatusMsg(err instanceof Error ? err.message : 'Failed to load document.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engine, initialDocId]);

  const handleFilesSelected = (files: FileList) => {
    const file = files[0];
    if (!file) return;
    setStatusMsg(`Opening ${file.name}…`);
    void (async () => {
      try {
        const doc = await (await loadIngest()).ingestFileToDocument(file);
        await storageClient.saveDocument(doc);
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('doc', doc.id);
        history.replaceState(null, '', nextUrl.toString());
        await loadDocIntoEngine(engine, doc);
        setStatusMsg(null);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : `Failed to open "${file.name}".`);
      }
    })();
  };

  return (
    <>
      <ReaderApp
        engine={engine}
        rootNode={document}
        surface={surface}
        onFilesSelected={handleFilesSelected}
      />
      {statusMsg && (
        <div
          role="status"
          style={{
            position: 'fixed',
            top: '60px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 80,
            padding: '7px 14px',
            borderRadius: '8px',
            background: 'var(--nova-bg-elevated)',
            color: 'var(--nova-text)',
            border: '1px solid var(--nova-border)',
            fontSize: '12.5px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
          }}
        >
          {statusMsg}
        </div>
      )}
    </>
  );
}

async function boot() {
  await initSettingsStore();
  const params = new URLSearchParams(window.location.search);
  const docId = params.get('doc');
  const surface: ReaderSurface = params.get('surface') === 'window' ? 'window' : 'tab';
  const engine = new ReaderEngine();

  const rootEl = document.getElementById('app');
  if (rootEl) {
    render(<ReaderPage engine={engine} surface={surface} initialDocId={docId} />, rootEl);
  }
}

void boot();
