import { STORAGE_KEYS } from '../shared/constants';

/**
 * "Read from here" opens a tab, window or side panel that should start playing once the
 * document is loaded. The background leaves a short-lived marker; the surface takes it.
 */
const MAX_AGE_MS = 30_000;

function localArea(): chrome.storage.StorageArea | null {
  return typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
}

export async function setPendingPlay(docId: string): Promise<void> {
  await localArea()?.set({ [STORAGE_KEYS.pendingPlay]: { docId, at: Date.now() } });
}

/** True (once) when the surface that loaded `docId` should start playing */
export async function takePendingPlay(docId: string): Promise<boolean> {
  const area = localArea();
  if (!area) return false;
  const got = (await area.get(STORAGE_KEYS.pendingPlay))[STORAGE_KEYS.pendingPlay] as
    | { docId?: string; at?: number }
    | undefined;
  if (!got || got.docId !== docId) return false;
  await area.remove(STORAGE_KEYS.pendingPlay);
  return typeof got.at === 'number' && Date.now() - got.at < MAX_AGE_MS;
}
