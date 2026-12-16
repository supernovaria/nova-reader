/**
 * The platform seam: the only things shared code needs from its host (the Chrome
 * extension or the web app). See docs/web-build-plan.md, "The platform seam".
 */
import type { StatsDelta } from '../storage/stats-store';

export type { StatsDelta };

export type AreaName = 'sync' | 'local';

export interface StorageArea {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

export interface Platform {
  kind: 'extension' | 'web';
  storage: Record<AreaName, StorageArea>;
  /** Changes from this and other contexts; fires only when a value actually changed */
  onStorageChanged(cb: (area: AreaName, changes: StorageChanges) => void): () => void;
  /** Serialised stats writer (extension: NOVA_STATS_ADD to the background; web: Web Locks + direct write) */
  addStats(delta: StatsDelta): Promise<void>;
  /** URL of the ingest worker (the only bundled asset resolved at runtime; fonts are relative CSS) */
  workerUrl(): string;
}
