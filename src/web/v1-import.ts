/**
 * One-time import of the v1 web reader's settings (localStorage `novaReaderSettings`,
 * same origin). Runs before the settings store loads; never writes the old key. Taken:
 * speed, RSVP text size, skip citations, and the colours mapped to the nearest theme.
 * v1 key bindings are skipped on purpose (the new keymap differs).
 */
import { platform } from '../platform';
import { STORAGE_KEYS } from '../shared/constants';
import { DEFAULT_SETTINGS, type NovaSettings } from '../shared/settings';

export const V1_SETTINGS_KEY = 'novaReaderSettings';
/** local: set once the import ran (with or without v1 settings) */
export const V1_IMPORTED_KEY = 'novaV1Imported';

function luminance(color: unknown): number | null {
  if (typeof color !== 'string') return null;
  const h = color.trim().replace('#', '');
  if (!/^[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(h)) return null;
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = Number.parseInt(full, 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

export function mapV1Settings(v1: Record<string, unknown>): Partial<NovaSettings> {
  const out: Partial<NovaSettings> = {};
  if (typeof v1.wpm === 'number' && Number.isFinite(v1.wpm)) out.wpm = Math.round(v1.wpm);
  if (typeof v1.fontSize === 'number' && Number.isFinite(v1.fontSize)) out.rsvpFontSize = Math.round(v1.fontSize);
  if (typeof v1.skipCitations === 'boolean') out.skipCitations = v1.skipCitations;
  if (v1.darkMode === 'dark') {
    out.theme = 'dark';
  } else if (v1.darkMode === 'light') {
    const lum = luminance(v1.backgroundColor);
    out.theme = lum !== null && lum < 0.5 ? 'dark' : 'light';
  } else if (v1.darkMode === 'system') {
    out.theme = 'system';
  }
  return out;
}

/** Returns the imported fields (empty when there was nothing to import or it already ran) */
export async function importV1SettingsOnce(storage: Pick<Storage, 'getItem'> = localStorage): Promise<Partial<NovaSettings>> {
  const p = platform();
  try {
    if (await p.storage.local.get(V1_IMPORTED_KEY)) return {};
    let mapped: Partial<NovaSettings> = {};
    const raw = storage.getItem(V1_SETTINGS_KEY);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) mapped = mapV1Settings(parsed as Record<string, unknown>);
      } catch {
        // unreadable v1 settings: nothing to import
      }
    }
    if (Object.keys(mapped).length > 0) {
      const existing = await p.storage.sync.get<Record<string, unknown>>(STORAGE_KEYS.settings);
      const base = existing && typeof existing === 'object' ? existing : { ...DEFAULT_SETTINGS };
      await p.storage.sync.set({ [STORAGE_KEYS.settings]: { ...base, ...mapped } });
    }
    await p.storage.local.set({ [V1_IMPORTED_KEY]: Date.now() });
    return mapped;
  } catch {
    return {};
  }
}
