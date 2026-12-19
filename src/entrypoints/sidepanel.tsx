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
import type { NovaDocument } from '../shared/types';
import { initSettingsStore } from '../storage/settings-store';
import { takePendingPlay } from '../storage/pending-play';
import { storageClient } from '../storage/storage-client';
import { ReaderApp } from '../ui/ReaderApp';

/** Extraction (Defuddle, Readability, EPUB) loads only when a file or paste is actually read */
const loadIngest = () => import('../ingestion/client-ingest');

interface SidePanelState {
  status: 'loading' | 'ready' | 'error';
  docId?: string;
  error?: string;
  updatedAt?: number;
}

async function loadDocIntoEngine(engine: ReaderEngine, doc: NovaDocument): Promise<void> {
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

function SidePanelApp({ engine }: { engine: ReaderEngine }) {
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;

    const applyState = async (state: SidePanelState | undefined) => {
      if (!state || disposed) return;
      if (state.status === 'loading') {
        setStatusBanner('Extracting page…');
        return;
      }
      if (state.status === 'error') {
        setStatusBanner(state.error || 'Could not extract page.');
        return;
      }
      if (state.status === 'ready' && state.docId) {
        try {
          const doc = await storageClient.getDocument(state.docId);
          if (disposed) return;
          if (doc) {
            await loadDocIntoEngine(engine, doc);
            setStatusBanner(null);
          } else {
            setStatusBanner('Document not found.');
          }
        } catch (err) {
          if (!disposed) {
            setStatusBanner(err instanceof Error ? err.message : 'Failed to load document.');
          }
        }
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local.get('novaSidePanelState').then((res) => {
        void applyState(res.novaSidePanelState as SidePanelState | undefined);
      });

      const onStorageChanged = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string,
      ) => {
        if (areaName !== 'local') return;
        const next = changes.novaSidePanelState?.newValue as SidePanelState | undefined;
        if (next) {
          void applyState(next);
        }
      };

      chrome.storage.onChanged.addListener(onStorageChanged);
      return () => {
        disposed = true;
        chrome.storage.onChanged.removeListener(onStorageChanged);
      };
    }

    return () => {
      disposed = true;
    };
  }, [engine]);

  const handleFilesSelected = (files: FileList) => {
    const file = files[0];
    if (!file) return;
    setStatusBanner(`Opening ${file.name}…`);
    void (async () => {
      try {
        const doc = await (await loadIngest()).ingestFileToDocument(file);
        await storageClient.saveDocument(doc);
        await loadDocIntoEngine(engine, doc);
        setStatusBanner(null);
      } catch (err) {
        setStatusBanner(err instanceof Error ? err.message : `Failed to open "${file.name}".`);
      }
    })();
  };

  return (
    <>
      <ReaderApp
        engine={engine}
        rootNode={document}
        surface="sidepanel"
        onFilesSelected={handleFilesSelected}
      />
      {statusBanner && (
        <div
          role="status"
          style={{
            position: 'fixed',
            top: '60px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 80,
            padding: '6px 12px',
            borderRadius: '8px',
            background: 'var(--nova-bg-elevated)',
            color: 'var(--nova-text)',
            border: '1px solid var(--nova-border)',
            fontSize: '12px',
            boxShadow: '0 8px 20px rgba(0,0,0,0.2)',
          }}
        >
          {statusBanner}
        </div>
      )}
    </>
  );
}

async function boot() {
  await initSettingsStore();
  const engine = new ReaderEngine();
  const rootEl = document.getElementById('app');
  if (rootEl) {
    render(<SidePanelApp engine={engine} />, rootEl);
  }
}

void boot();
