/**
 * platform(): the host the shared code runs in. Resolved on every call (never at
 * import time): the value given to setPlatform() if any; else the Chrome platform
 * when chrome.storage.sync exists (not `typeof chrome`: ordinary Chrome pages have
 * window.chrome); else a no-op platform. The web entry calls setPlatform(web) before
 * initSettingsStore(). web.ts is not imported here, so the extension never bundles it.
 */
import { chromePlatform } from './chrome';
import { noopPlatform } from './noop';
import type { Platform } from './types';

export type { AreaName, Platform, StorageArea, StorageChanges } from './types';

let override: Platform | null = null;

/** Pass null to go back to auto-detection (tests) */
export function setPlatform(p: Platform | null): void {
  override = p;
}

export function platform(): Platform {
  if (override) return override;
  const c = (globalThis as { chrome?: { storage?: { sync?: unknown } } }).chrome;
  if (c?.storage?.sync) return chromePlatform;
  return noopPlatform;
}
