/**
 * arXiv links: `abs/<id>` and `pdf/<id>` pages read the paper's HTML version
 * (`arxiv.org/html/<id>`) when it exists; the PDF is the fallback.
 */

const ARXIV_HOSTS = new Set(['arxiv.org', 'www.arxiv.org', 'export.arxiv.org']);
/** New-style ids (2407.04622, optional version) and old-style ones (hep-th/9901001) */
const ID_RE = /^((?:\d{4}\.\d{4,5})|(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}))(v\d+)?$/;

export interface ArxivLink {
  /** Without version unless the link named one ("2407.04622v2") */
  id: string;
  kind: 'abs' | 'pdf' | 'html';
}

export function parseArxivUrl(raw: string): ArxivLink | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!ARXIV_HOSTS.has(u.hostname.toLowerCase())) return null;
  const m = /^\/(abs|pdf|html)\/(.+?)(?:\.pdf)?\/?$/.exec(u.pathname);
  if (!m) return null;
  const id = m[2];
  const idm = ID_RE.exec(id);
  if (!idm) return null;
  return { id: idm[1] + (idm[2] ?? ''), kind: m[1] as ArxivLink['kind'] };
}

/**
 * The URLs to try for an arXiv link, best first: the HTML version, then the PDF.
 * Non-arXiv URLs come back unchanged as the only candidate.
 */
export function arxivCandidates(raw: string): string[] {
  const link = parseArxivUrl(raw);
  if (!link) return [raw];
  return [`https://arxiv.org/html/${link.id}`, `https://arxiv.org/pdf/${link.id}`];
}
