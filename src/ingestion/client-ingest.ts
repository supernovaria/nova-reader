import type {
  IngestWorkerRequest,
  IngestWorkerResponse,
  NovaDocument,
} from '../shared/types';
import { ingestEpub } from './epub-ingestor';
import { ingestHtml } from './html-ingestor';

interface PendingJob {
  resolve: (doc: NovaDocument) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let jobSeq = 0;
const pendingJobs = new Map<string, PendingJob>();

function nextJobId(): string {
  jobSeq += 1;
  return `ingest-${Date.now()}-${jobSeq}`;
}

function rejectAllPending(err: Error): void {
  for (const [, job] of pendingJobs) {
    job.reject(err);
  }
  pendingJobs.clear();
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) {
    return null;
  }

  try {
    const workerUrl = chrome.runtime.getURL('dist/ingest.worker.js');
    const worker = new Worker(workerUrl, { type: 'module' });

    worker.addEventListener('message', (event: MessageEvent<IngestWorkerResponse>) => {
      const msg = event.data;
      if (!msg || !msg.id) return;
      const job = pendingJobs.get(msg.id);
      if (!job) return;
      pendingJobs.delete(msg.id);
      if (msg.ok) {
        job.resolve(msg.doc);
      } else {
        job.reject(new Error(msg.error || 'Worker ingestion failed'));
      }
    });

    worker.addEventListener('error', (event: ErrorEvent) => {
      const error = new Error(event.message || 'Ingest worker error');
      workerInstance = null;
      rejectAllPending(error);
    });

    workerInstance = worker;
    return workerInstance;
  } catch {
    return null;
  }
}

async function runInThreadFallback(req: IngestWorkerRequest): Promise<NovaDocument> {
  const { assembleDocument } = await import('./assemble');
  switch (req.type) {
    case 'INGEST_MARKDOWN': {
      const { ingestMarkdown } = await import('./markdown-ingestor');
      const raw = ingestMarkdown(req.text, {
        title: req.title,
        sourceType: req.sourceType ?? 'markdown',
        url: req.url,
      });
      return assembleDocument(raw);
    }
    case 'INGEST_PDF': {
      const { ingestPdf } = await import('./pdf-ingestor');
      const raw = await ingestPdf(req.buffer, req.fileName);
      return assembleDocument(raw);
    }
    case 'ASSEMBLE_RAW': {
      return assembleDocument(req.raw);
    }
  }
}

function dispatchToWorker(
  req: IngestWorkerRequest,
  transfer?: Transferable[],
): Promise<NovaDocument> {
  const worker = getWorker();
  if (!worker) {
    return runInThreadFallback(req);
  }

  return new Promise<NovaDocument>((resolve, reject) => {
    pendingJobs.set(req.id, { resolve, reject });
    try {
      if (transfer && transfer.length > 0) {
        worker.postMessage(req, transfer);
      } else {
        worker.postMessage(req);
      }
    } catch (err) {
      pendingJobs.delete(req.id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function hasMeaningfulHtmlTags(html: string): boolean {
  return /<(?:p|div|h[1-6]|article|section|main|header|footer|aside|ul|ol|li|blockquote|pre|code|table|thead|tbody|tr|td|th|em|strong|b|i|u|s|a|span|figure|figcaption|img|br|hr|math)\b/i.test(
    html,
  );
}

async function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file as ArrayBuffer'));
    reader.readAsArrayBuffer(file);
  });
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file as text'));
    reader.readAsText(file);
  });
}

/**
 * Ingest a local File (.pdf, .epub, .html, .htm, .md, .markdown, .txt) into a NovaDocument.
 * Extension-page helper only (MUST NOT be imported by content.ts).
 */
export async function ingestFileToDocument(file: File): Promise<NovaDocument> {
  const lower = file.name.toLowerCase();
  const id = nextJobId();

  if (lower.endsWith('.pdf')) {
    const buffer = await readFileAsArrayBuffer(file);
    return dispatchToWorker(
      { id, type: 'INGEST_PDF', buffer, fileName: file.name },
      [buffer],
    );
  }

  if (lower.endsWith('.epub')) {
    const buffer = await readFileAsArrayBuffer(file);
    const raw = await ingestEpub(buffer, file.name);
    return dispatchToWorker({ id, type: 'ASSEMBLE_RAW', raw });
  }

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const html = await readFileAsText(file);
    const raw = ingestHtml(html, { title: file.name, sourceType: 'paste' });
    return dispatchToWorker({ id, type: 'ASSEMBLE_RAW', raw });
  }

  const text = await readFileAsText(file);
  return dispatchToWorker({
    id,
    type: 'INGEST_MARKDOWN',
    text,
    title: file.name,
    sourceType: 'markdown',
  });
}

/**
 * Ingest pasted clipboard or textarea content into a NovaDocument.
 * Extension-page helper only (MUST NOT be imported by content.ts).
 */
export async function ingestPasteToDocument(input: {
  html?: string;
  text: string;
  title?: string;
}): Promise<NovaDocument> {
  const id = nextJobId();
  const trimmedHtml = input.html?.trim();
  const cleanTitle = input.title?.trim() || undefined;

  if (trimmedHtml && hasMeaningfulHtmlTags(trimmedHtml)) {
    const raw = ingestHtml(trimmedHtml, {
      sourceType: 'paste',
      title: cleanTitle,
    });
    if (raw.blocks.length > 0 || !input.text.trim()) {
      return dispatchToWorker({ id, type: 'ASSEMBLE_RAW', raw });
    }
  }

  return dispatchToWorker({
    id,
    type: 'INGEST_MARKDOWN',
    text: input.text,
    title: cleanTitle ?? 'Pasted Text',
    sourceType: 'paste',
  });
}
