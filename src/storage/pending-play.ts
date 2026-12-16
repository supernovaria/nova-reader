import { platform } from '../platform';
import { STORAGE_KEYS } from '../shared/constants';

/**
 * "Read from here" opens a tab, window or side panel that should start playing once the
 * document is loaded. The background leaves a short-lived marker; the surface takes it.
 */
const MAX_AGE_MS = 30_000;

export async function setPendingPlay(docId: string): Promise<void> {
  await platform().storage.local.set({ [STORAGE_KEYS.pendingPlay]: { docId, at: Date.now() } });
}

/** True (once) when the surface that loaded `docId` should start playing */
export async function takePendingPlay(docId: string): Promise<boolean> {
  const area = platform().storage.local;
  const got = await area.get<{ docId?: string; at?: number }>(STORAGE_KEYS.pendingPlay);
  if (!got || got.docId !== docId) return false;
  await area.remove(STORAGE_KEYS.pendingPlay);
  return typeof got.at === 'number' && Date.now() - got.at < MAX_AGE_MS;
}
