import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { MAX_RECENT_SESSIONS } from '../shared/constants';
import { canonicalizeUrl } from '../shared/hash';
import type {
  ArticleHighlight,
  DbRpcCall,
  NovaDocument,
  ReadingSession,
} from '../shared/types';

const DB_NAME = 'nova-reader-v2';
const DB_VERSION = 1;

interface NovaDbSchema extends DBSchema {
  documents: {
    key: string;
    value: NovaDocument;
  };
  sessions: {
    key: string;
    value: ReadingSession;
    indexes: {
      'by-url': string;
      'by-updated': number;
    };
  };
  highlights: {
    key: string;
    value: ArticleHighlight;
    indexes: {
      'by-doc': string;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<NovaDbSchema>> | null = null;
let touchCounter = 0;
const touchSeq = new Map<string, number>();

function recordTouch(docId: string): void {
  touchCounter += 1;
  touchSeq.set(docId, touchCounter);
}

export async function getDb(): Promise<IDBPDatabase<NovaDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<NovaDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('documents')) {
          db.createObjectStore('documents', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('sessions')) {
          const sessions = db.createObjectStore('sessions', { keyPath: 'docId' });
          sessions.createIndex('by-url', 'url');
          sessions.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('highlights')) {
          const highlights = db.createObjectStore('highlights', { keyPath: 'id' });
          highlights.createIndex('by-doc', 'docId');
        }
      },
    });
  }
  return dbPromise;
}

/**
 * Reset cached DB connection (primarily for isolated tests).
 */
export async function resetDbConnectionForTest(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  touchCounter = 0;
  touchSeq.clear();
}

/**
 * Keeps the library at MAX_RECENT_SESSIONS documents: the least recently used go, with their
 * sessions and highlights. Recency is the session's `updatedAt` (a document without a session
 * falls back to its `meta.createdAt`); ties go by touch order in this context. Reads only
 * keys and sessions, plus the few documents that have no session, never every token array.
 */
async function evictLruIfNeeded(
  db: IDBPDatabase<NovaDbSchema>,
  protectedDocId: string,
): Promise<void> {
  const tx = db.transaction(['documents', 'sessions', 'highlights'], 'readwrite');
  const docStore = tx.objectStore('documents');
  const sessionStore = tx.objectStore('sessions');
  const highlightStore = tx.objectStore('highlights');

  const [docIds, sessions] = await Promise.all([docStore.getAllKeys(), sessionStore.getAll()]);

  const recencyMap = new Map<string, { ts: number; seq: number }>();
  for (const session of sessions) {
    recencyMap.set(session.docId, {
      ts: session.updatedAt ?? 0,
      seq: touchSeq.get(session.docId) ?? 0,
    });
  }
  const withoutSession = docIds.filter((id) => !recencyMap.has(id));
  if (recencyMap.size + withoutSession.length <= MAX_RECENT_SESSIONS) {
    await tx.done;
    return;
  }
  const loose = await Promise.all(withoutSession.map((id) => docStore.get(id)));
  withoutSession.forEach((id, i) => {
    recencyMap.set(id, { ts: loose[i]?.meta.createdAt ?? 0, seq: touchSeq.get(id) ?? 0 });
  });

  const ordered = Array.from(recencyMap.entries())
    .filter(([id]) => id !== protectedDocId)
    .sort((a, b) => {
      if (a[1].ts !== b[1].ts) return a[1].ts - b[1].ts;
      return a[1].seq - b[1].seq;
    });

  const excess = recencyMap.size - MAX_RECENT_SESSIONS;
  const toEvict = ordered.slice(0, excess);

  for (const [docId] of toEvict) {
    const highlightKeys = await highlightStore.index('by-doc').getAllKeys(docId);
    await Promise.all([
      docStore.delete(docId),
      sessionStore.delete(docId),
      ...highlightKeys.map((key) => highlightStore.delete(key)),
    ]);
    touchSeq.delete(docId);
  }

  await tx.done;
}

export async function getDocument(docId: string): Promise<NovaDocument | undefined> {
  const db = await getDb();
  return db.get('documents', docId);
}

export async function saveDocument(doc: NovaDocument): Promise<void> {
  const db = await getDb();
  recordTouch(doc.id);
  await db.put('documents', doc);
  await evictLruIfNeeded(db, doc.id);
}

export async function getSession(docId: string): Promise<ReadingSession | undefined> {
  const db = await getDb();
  return db.get('sessions', docId);
}

export async function getSessionByUrl(url: string): Promise<ReadingSession | undefined> {
  const canonical = canonicalizeUrl(url);
  if (!canonical) return undefined;
  const db = await getDb();
  const matches = await db.getAllFromIndex('sessions', 'by-url', canonical);
  if (matches.length === 0) return undefined;
  let best = matches[0];
  for (let i = 1; i < matches.length; i++) {
    if (matches[i].updatedAt > best.updatedAt) {
      best = matches[i];
    }
  }
  return best;
}

export async function saveSession(session: ReadingSession): Promise<void> {
  const db = await getDb();
  const normalized: ReadingSession =
    session.url && session.url.trim().length > 0
      ? { ...session, url: canonicalizeUrl(session.url) }
      : { ...session };
  recordTouch(normalized.docId);
  // No eviction here: a session save never adds a document (saveDocument evicts)
  await db.put('sessions', normalized);
}

export async function getRecentSessions(limit = MAX_RECENT_SESSIONS): Promise<ReadingSession[]> {
  const db = await getDb();
  const tx = db.transaction('sessions', 'readonly');
  const index = tx.store.index('by-updated');
  const results: ReadingSession[] = [];
  let cursor = await index.openCursor(null, 'prev');
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return results;
}

export async function getHighlights(docId: string): Promise<ArticleHighlight[]> {
  const db = await getDb();
  const list = await db.getAllFromIndex('highlights', 'by-doc', docId);
  return list.sort((a, b) => a.startToken - b.startToken || a.createdAt - b.createdAt);
}

export async function saveHighlight(highlight: ArticleHighlight): Promise<void> {
  const db = await getDb();
  await db.put('highlights', highlight);
}

export async function deleteHighlight(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('highlights', id);
}

/** Removes a document with its reading session and highlights (the library's delete) */
export async function deleteDocument(docId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['documents', 'sessions', 'highlights'], 'readwrite');
  const highlights = tx.objectStore('highlights');
  const highlightKeys = await highlights.index('by-doc').getAllKeys(docId);
  await Promise.all([
    tx.objectStore('documents').delete(docId),
    tx.objectStore('sessions').delete(docId),
    ...highlightKeys.map((key) => highlights.delete(key)),
  ]);
  await tx.done;
  touchSeq.delete(docId);
}

export async function handleDbRpc(call: DbRpcCall): Promise<unknown> {
  switch (call.method) {
    case 'getDocument':
      return getDocument(...call.args);
    case 'saveDocument':
      return saveDocument(...call.args);
    case 'getSession':
      return getSession(...call.args);
    case 'getSessionByUrl':
      return getSessionByUrl(...call.args);
    case 'saveSession':
      return saveSession(...call.args);
    case 'getRecentSessions':
      return getRecentSessions(...call.args);
    case 'getHighlights':
      return getHighlights(...call.args);
    case 'saveHighlight':
      return saveHighlight(...call.args);
    case 'deleteHighlight':
      return deleteHighlight(...call.args);
  }
}
