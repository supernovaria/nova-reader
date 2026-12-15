export function canonicalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    const keysToDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (key.toLowerCase().startsWith('utm_')) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    const hashIdx = trimmed.indexOf('#');
    return hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  }
}

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function fnv1a64Hex(input: string): string {
  let hash = FNV_OFFSET_BASIS_64;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

export function computeDocId(input: {
  url?: string;
  title?: string;
  contentSample: string;
  isSelection?: boolean;
}): string {
  const canonicalUrl = input.url ? canonicalizeUrl(input.url) : '';
  const mode = input.isSelection ? 'sel' : 'doc';
  const title = (input.title ?? '').trim();
  const sample = input.contentSample.slice(0, 512);
  return fnv1a64Hex(`${mode}|${canonicalUrl}|${title}|${sample}`);
}
