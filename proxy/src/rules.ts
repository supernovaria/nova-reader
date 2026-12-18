/**
 * The pure rules of the Nova Reader proxy (no Workers APIs, unit-tested in the repo's Vitest run):
 * which origins may call it, which targets it may fetch, which content it passes on.
 */

/** Sites allowed to call the proxy. Dev servers on localhost / 127.0.0.1 (any port) too. */
export const ALLOWED_ORIGINS: readonly string[] = ['https://supernovaria.github.io', 'https://reader.nova-projects.cc'];

export const MAX_BYTES = 15 * 1024 * 1024;
export const TIMEOUT_MS = 12_000;
export const MAX_REDIRECTS = 5;
/** Edge cache lifetime for successful answers */
export const CACHE_SECONDS = 600;

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ALLOWED_TYPES = new Set([
  'text/html',
  'text/plain',
  'text/markdown',
  'application/xhtml+xml',
  'application/pdf',
  'application/epub+zip',
]);

/** True when `origin` (the request's Origin header) may use the proxy */
export function isAllowedOrigin(origin: string | null | undefined, allowed: readonly string[] = ALLOWED_ORIGINS): boolean {
  if (!origin) return false;
  if (allowed.includes(origin)) return true;
  return /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(origin);
}

/**
 * Why a target URL must not be fetched, or null when it may be: only http(s) on the default
 * port, no credentials in the URL, and no host that points inwards — localhost, IP literals
 * (v4 / v6), single-label names, and the private-use suffixes `.local`, `.internal`,
 * `.localhost`, `.home.arpa`, `.lan`, `.intranet`, `.corp`.
 */
export function targetProblem(raw: string | null | undefined): string | null {
  if (!raw) return 'missing url parameter';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'only http and https URLs';
  if (u.username || u.password) return 'URLs with credentials are refused';
  if (u.port) return 'only the default port';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost') return 'private host';
  if (host.startsWith('[') || host.includes(':')) return 'IP addresses are refused';
  // The URL parser normalises 0x7f.1, 2130706433 and friends to dotted quads
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return 'IP addresses are refused';
  if (!host.includes('.')) return 'private host';
  if (/\.(?:local|internal|localhost|home\.arpa|lan|intranet|corp)$/.test(host)) return 'private host';
  return null;
}

/** The media type of a Content-Type header, lower-cased, without parameters */
export function mediaType(contentType: string | null | undefined): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase();
}

/**
 * True for content the reader can open. `application/octet-stream` (and a missing type) is
 * accepted only when the URL path ends in .pdf or .epub, as some file hosts send it so.
 */
export function isAllowedContentType(contentType: string | null | undefined, url = ''): boolean {
  const type = mediaType(contentType);
  if (ALLOWED_TYPES.has(type)) return true;
  if (type === '' || type === 'application/octet-stream') {
    try {
      return /\.(?:pdf|epub)$/i.test(new URL(url).pathname);
    } catch {
      return false;
    }
  }
  return false;
}
