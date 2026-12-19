import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_RECENT_SESSIONS } from '../src/shared/constants';
import type { NovaDocument } from '../src/shared/types';
import {
  getDb,
  getDocument,
  getHighlights,
  getSession,
  resetDbConnectionForTest,
  saveDocument,
  saveHighlight,
  saveSession,
} from '../src/storage/idb-store';

function doc(id: string, createdAt: number): NovaDocument {
  return {
    id,
    meta: { sourceType: 'markdown', title: id, createdAt },
    blocks: [],
    headings: [],
    footnotes: {},
    tokens: [],
    sentenceStarts: [],
    chunks2: [],
    chunks3: [],
  };
}

const session = (docId: string, updatedAt: number) => ({
  docId,
  title: docId,
  tokenIndex: 1,
  totalTokens: 10,
  mode: 'prose' as const,
  updatedAt,
});

async function wipe(): Promise<void> {
  await resetDbConnectionForTest();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('nova-reader-v2');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

async function storedDocIds(): Promise<string[]> {
  const db = await getDb();
  return ((await db.getAllKeys('documents')) as string[]).sort();
}

describe('library eviction (LRU)', () => {
  beforeEach(wipe);
  afterEach(wipe);

  it('under the cap nothing is evicted, and session saves never evict', async () => {
    for (let i = 0; i < MAX_RECENT_SESSIONS; i++) {
      await saveDocument(doc(`d${i}`, 1000 + i));
      await saveSession(session(`d${i}`, 5000 + i));
    }
    // Sessions for documents that are not stored don't push anything out either
    for (let i = 0; i < 5; i++) await saveSession(session(`orphan${i}`, 9000 + i));
    expect(await storedDocIds()).toHaveLength(MAX_RECENT_SESSIONS);
    for (let i = 0; i < MAX_RECENT_SESSIONS; i++) expect(await getSession(`d${i}`)).toBeDefined();
  });

  it('evicts the least recently read (session updatedAt), not the oldest saved', async () => {
    for (let i = 0; i < MAX_RECENT_SESSIONS; i++) {
      await saveDocument(doc(`d${i}`, 1000 + i));
      // Read order reversed: d0 was read most recently, d29 longest ago
      await saveSession(session(`d${i}`, 100_000 - i));
    }
    await saveDocument(doc('new', 2000));
    const ids = await storedDocIds();
    expect(ids).toHaveLength(MAX_RECENT_SESSIONS);
    expect(ids).toContain('new');
    expect(ids).toContain('d0');
    expect(ids).not.toContain(`d${MAX_RECENT_SESSIONS - 1}`);
    expect(await getSession(`d${MAX_RECENT_SESSIONS - 1}`)).toBeUndefined();
  });

  it('a document without a session ranks by its createdAt; the one just saved is never evicted', async () => {
    // d-early has no session and an early createdAt: it goes before any read document
    await saveDocument(doc('d-early', 10));
    for (let i = 0; i < MAX_RECENT_SESSIONS - 1; i++) {
      await saveDocument(doc(`d${i}`, 1000 + i));
      await saveSession(session(`d${i}`, 5000 + i));
    }
    // The newcomer has the oldest timestamp of all but is protected
    await saveDocument(doc('newcomer', 1));
    const ids = await storedDocIds();
    expect(ids).toContain('newcomer');
    expect(ids).not.toContain('d-early');
    expect(ids).toHaveLength(MAX_RECENT_SESSIONS);
  });

  it('evicting a document also removes its session and highlights, and leaves others alone', async () => {
    for (let i = 0; i < MAX_RECENT_SESSIONS; i++) {
      await saveDocument(doc(`d${i}`, 1000 + i));
      await saveSession(session(`d${i}`, 5000 + i));
    }
    await saveHighlight({ id: 'h-old', docId: 'd0', startToken: 0, endToken: 1, text: 'x', createdAt: 1 });
    await saveHighlight({ id: 'h-old2', docId: 'd0', startToken: 2, endToken: 3, text: 'y', createdAt: 2 });
    await saveHighlight({ id: 'h-keep', docId: 'd1', startToken: 0, endToken: 1, text: 'z', createdAt: 3 });
    await saveDocument(doc('new', 9999));
    expect(await getDocument('d0')).toBeUndefined();
    expect(await getSession('d0')).toBeUndefined();
    expect(await getHighlights('d0')).toEqual([]);
    expect((await getHighlights('d1')).map((h) => h.id)).toEqual(['h-keep']);
    expect(await getDocument('d1')).toBeDefined();
  });
});
