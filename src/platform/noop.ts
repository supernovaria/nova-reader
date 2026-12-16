import type { Platform, StorageArea } from './types';

const emptyArea: StorageArea = {
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  remove: () => Promise.resolve(),
};

/**
 * No host storage (a page with neither chrome.storage nor a setPlatform call, e.g. a
 * test without the chrome mock): nothing is kept and nothing is reported. Its kind is
 * 'extension' so storage-client keeps its origin-based choice.
 */
export const noopPlatform: Platform = {
  kind: 'extension',
  storage: { sync: emptyArea, local: emptyArea },
  onStorageChanged: () => () => undefined,
  addStats: () => Promise.resolve(),
  workerUrl: () => '',
};
