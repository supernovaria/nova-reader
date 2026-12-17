/**
 * URL allowlists for everything that ends up in an `href` or `src` the reader renders.
 *
 * Prefix checks like `startsWith('javascript:')` miss what the URL parser forgives: leading C0
 * controls (`&#1;javascript:`), tabs and newlines inside the scheme (`java&#9;script:`), mixed case.
 * So these resolve with `new URL(raw, base)` and check the parsed protocol instead.
 *
 * - Links: http:, https:, mailto: and same-document `#fragment` anchors (kept as written).
 * - Images: http:, https:, blob: and `data:image/*`.
 * Without a usable base the URL is returned trimmed, as written (a relative one cannot carry a scheme).
 */

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const IMAGE_PROTOCOLS = new Set(['http:', 'https:', 'blob:']);

/** Used only to tell "relative" from "malformed" when there is no base. */
const PROBE_BASE = 'https://nova-reader.invalid/';

function usableBase(base?: string | null): string | undefined {
  if (!base || base === 'about:blank') return undefined;
  try {
    new URL(base);
    return base;
  } catch {
    return undefined;
  }
}

/**
 * Parse `raw` against `base`. `keepRaw` is true without a usable base: the caller then returns the
 * string as written (it has nothing to resolve against, and an absolute URL stays unnormalised).
 */
function parse(raw: string, base?: string | null): { url: URL; keepRaw: boolean } | null {
  const b = usableBase(base);
  try {
    return { url: new URL(raw, b), keepRaw: !b };
  } catch {
    if (b) return null;
    try {
      return { url: new URL(raw, PROBE_BASE), keepRaw: true };
    } catch {
      return null;
    }
  }
}

/** A safe link target, resolved against `base`, or `undefined` for anything not allowlisted. */
export function safeLinkUrl(raw: string | null | undefined, base?: string | null): string | undefined {
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('#')) return trimmed;
  const p = parse(trimmed, base);
  if (!p || !LINK_PROTOCOLS.has(p.url.protocol)) return undefined;
  return p.keepRaw ? trimmed : p.url.href;
}

/** A safe image source, resolved against `base`, or `undefined`. */
export function safeImageUrl(raw: string | null | undefined, base?: string | null): string | undefined {
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const p = parse(trimmed, base);
  if (!p) return undefined;
  const proto = p.url.protocol;
  if (proto === 'data:') {
    return /^image\//i.test(p.url.pathname) ? trimmed : undefined;
  }
  if (!IMAGE_PROTOCOLS.has(proto)) return undefined;
  return p.keepRaw ? trimmed : p.url.href;
}
