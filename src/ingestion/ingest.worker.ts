import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
import { assembleDocument } from './assemble';
import { ingestMarkdown } from './markdown-ingestor';
import { ingestPdf } from './pdf-ingestor';
import type { IngestWorkerRequest, IngestWorkerResponse } from '../shared/types';

// Register PDF.js worker handler directly on the worker thread (no chrome.runtime in Dedicated Workers)
(globalThis as unknown as { pdfjsWorker: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
  WorkerMessageHandler,
};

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
