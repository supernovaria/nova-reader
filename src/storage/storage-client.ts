import type {
  ArticleHighlight,
  DbRpcCall,
  NovaDocument,
  ReadingSession,
} from '../shared/types';
import * as idbStore from './idb-store';

export { handleDbRpc } from './idb-store';

let forceRpcForTest = false;

export function setForceRpcForTest(force: boolean): void {
  forceRpcForTest = force;
}

export function isExtensionOrigin(): boolean {
  if (forceRpcForTest) return false;
  if (typeof location !== 'undefined') {
    if (location.protocol === 'chrome-extension:' || location.protocol === 'about:') {
      return true;
    }
  }
  const maybeProcess = (
    globalThis as unknown as { process?: { env?: Record<string, unknown> } }
  ).process;
  if (maybeProcess && Boolean(maybeProcess.env?.VITEST)) {
    return true;
  }
  return false;
}

async function sendDbRpc<T>(call: DbRpcCall): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('chrome.runtime.sendMessage is unavailable for NOVA_DB_RPC');
  }
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'NOVA_DB_RPC',
    call,
  });
  if (
    response &&
    typeof response === 'object' &&
    'ok' in response &&
    typeof (response as { ok: unknown }).ok === 'boolean'
  ) {
    const envelope = response as {
      ok: boolean;
      result?: unknown;
      data?: unknown;
      error?: string;
    };
    if (!envelope.ok) {
      throw new Error(envelope.error ?? 'NOVA_DB_RPC call failed');
    }
    return ('result' in envelope ? envelope.result : envelope.data) as T;
  }
  return response as T;
}

export const storageClient = {
  getDocument: (docId: string): Promise<NovaDocument | undefined> =>
    isExtensionOrigin()
      ? idbStore.getDocument(docId)
      : sendDbRpc<NovaDocument | undefined>({ method: 'getDocument', args: [docId] }),

  saveDocument: (doc: NovaDocument): Promise<void> =>
    isExtensionOrigin()
      ? idbStore.saveDocument(doc)
      : sendDbRpc<void>({ method: 'saveDocument', args: [doc] }),

  getSession: (docId: string): Promise<ReadingSession | undefined> =>
    isExtensionOrigin()
      ? idbStore.getSession(docId)
      : sendDbRpc<ReadingSession | undefined>({ method: 'getSession', args: [docId] }),

  getSessionByUrl: (url: string): Promise<ReadingSession | undefined> =>
    isExtensionOrigin()
      ? idbStore.getSessionByUrl(url)
      : sendDbRpc<ReadingSession | undefined>({ method: 'getSessionByUrl', args: [url] }),

  saveSession: (session: ReadingSession): Promise<void> =>
    isExtensionOrigin()
      ? idbStore.saveSession(session)
      : sendDbRpc<void>({ method: 'saveSession', args: [session] }),

  getRecentSessions: (limit?: number): Promise<ReadingSession[]> =>
    isExtensionOrigin()
      ? idbStore.getRecentSessions(limit)
      : sendDbRpc<ReadingSession[]>({ method: 'getRecentSessions', args: [limit] }),

  getHighlights: (docId: string): Promise<ArticleHighlight[]> =>
    isExtensionOrigin()
      ? idbStore.getHighlights(docId)
      : sendDbRpc<ArticleHighlight[]>({ method: 'getHighlights', args: [docId] }),

  saveHighlight: (highlight: ArticleHighlight): Promise<void> =>
    isExtensionOrigin()
      ? idbStore.saveHighlight(highlight)
      : sendDbRpc<void>({ method: 'saveHighlight', args: [highlight] }),

  deleteHighlight: (id: string): Promise<void> =>
    isExtensionOrigin()
      ? idbStore.deleteHighlight(id)
      : sendDbRpc<void>({ method: 'deleteHighlight', args: [id] }),
};
