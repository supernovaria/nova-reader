import { assembleDocument } from './assemble';
import { ingestMarkdown } from './markdown-ingestor';
import type { IngestWorkerRequest, IngestWorkerResponse } from '../shared/types';

type IngestPdf = typeof import('./pdf-ingestor').ingestPdf;
let pdfReady: Promise<IngestPdf> | null = null;

/**
 * pdf.js (about 1.3 MB) loads only for the first PDF job, not for pastes, HTML or EPUB.
 * Its worker handler is registered on this thread (pdf.js runs its "fake worker" here:
 * no nested workers, no chrome.runtime in dedicated workers) before the first document.
 */
function loadPdf(): Promise<IngestPdf> {
  pdfReady ??= Promise.all([import('pdfjs-dist/build/pdf.worker.mjs'), import('./pdf-ingestor')]).then(
    ([worker, ingestor]) => {
      (globalThis as unknown as { pdfjsWorker: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
        WorkerMessageHandler: worker.WorkerMessageHandler,
      };
      return ingestor.ingestPdf;
    },
    (err: unknown) => {
      pdfReady = null;
      throw err;
    },
  );
  return pdfReady;
}

async function handleRequest(req: IngestWorkerRequest): Promise<IngestWorkerResponse> {
  switch (req.type) {
    case 'INGEST_MARKDOWN': {
      const raw = ingestMarkdown(req.text, {
        title: req.title,
        sourceType: req.sourceType ?? 'markdown',
        url: req.url,
      });
      return { id: req.id, ok: true, doc: assembleDocument(raw) };
    }
    case 'INGEST_PDF': {
      const ingestPdf = await loadPdf();
      const raw = await ingestPdf(req.buffer, req.fileName);
      return { id: req.id, ok: true, doc: assembleDocument(raw) };
    }
    case 'ASSEMBLE_RAW': {
      return { id: req.id, ok: true, doc: assembleDocument(req.raw) };
    }
  }
}

self.addEventListener('message', (event: MessageEvent<IngestWorkerRequest>) => {
  const req = event.data;
  void handleRequest(req)
    .then((response) => {
      self.postMessage(response);
    })
    .catch((err: unknown) => {
      const response: IngestWorkerResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(response);
    });
});
