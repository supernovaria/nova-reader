import { TokenFlag, type DocSection, type NovaDocument, type SectionKind } from '../shared/types';

/** Optional "4.", "A.1", "B " numbering in front of a heading title */
const NUMBERING = String.raw`(?:(?:\d+|[A-Z])(?:\.\d+)*\.?\s+)?`;

const REFERENCES_RE = new RegExp(
  `^${NUMBERING}(?:references|bibliography|works cited|literature cited|cited literature|sources)\\b`,
  'i',
);

/** Everything that is neither references nor comments folds into "appendix" */
const APPENDIX_RE = new RegExp(
  `^${NUMBERING}(?:acknowledge?ments?|appendix|appendices|supplementary (?:materials?|information|figures|tables)|` +
    `supplemental (?:materials?|information)|author contributions?|funding|competing interests?|` +
    `conflicts? of interests?|declaration of (?:competing )?interests?|data (?:and code )?availability|` +
    `code availability|ethics statement)\\b`,
  'i',
);

/** "Discussion" alone is a normal section of a paper, so only reader-comment phrasings count */
const COMMENTS_RE =
  /^(?:\d+\s+)?(?:comments?|responses?|replies|reader comments|join the discussion|leave a (?:reply|comment)|(?:\d+|one|two|three)\s+thoughts? on\b)/i;

/** Lettered appendix headings ("A Proofs", "B.2 Setup") that follow other back matter */
const LETTERED_RE = /^[A-Z](?:\.\d+)*\.?\s+\S/;

/** Back matter past this share of the text always counts */
const MIN_BACK_MATTER_SHARE = 0.33;
/** Earlier, it counts once at least this many main sections (same or higher level) precede it,
    so a table of contents or a stray early heading can't match. Papers with long appendices
    (prompt listings, proofs) often start their back matter well before a third of the text. */
const MIN_MAIN_SECTIONS_BEFORE = 2;
/** ...but never in the first few percent of the text */
const MIN_EARLY_SHARE = 0.03;

/**
 * Whether a back-matter heading at index `i` is real back matter rather than a table of
 * contents entry or similar: far enough into the text, or preceded by enough main sections.
 */
export function isPlausibleBackMatter(doc: NovaDocument, i: number): boolean {
  const n = doc.tokens.length;
  const h = doc.headings[i];
  if (!h) return false;
  if (h.startToken >= n * MIN_BACK_MATTER_SHARE) return true;
  if (h.startToken < n * MIN_EARLY_SHARE) return false;
  let main = 0;
  for (let j = 0; j < i; j++) {
    const p = doc.headings[j];
    if (p.level <= h.level && p.startToken < h.startToken && !classifyHeading(p.title)) main++;
  }
  return main >= MIN_MAIN_SECTIONS_BEFORE;
}
/** A comments heading this close to the start is the article's own heading */
const MIN_COMMENTS_TOKEN = 50;

export function classifyHeading(title: string): SectionKind | null {
  const t = title.trim();
  if (REFERENCES_RE.test(t)) return 'references';
  if (APPENDIX_RE.test(t)) return 'appendix';
  if (COMMENTS_RE.test(t)) return 'comments';
  return null;
}

function countWords(doc: NovaDocument, start: number, end: number): number {
  let n = 0;
  for (let i = start; i < end; i++) {
    const f = doc.tokens[i]?.flags ?? 0;
    if (!(f & (TokenFlag.InspectableMedia | TokenFlag.Citation))) n++;
  }
  return n;
}

/**
 * Back-matter sections (references, appendices and other back matter, reader comments),
 * each running from its heading to the next heading of the same or a higher level.
 * Works on any saved document: it only reads headings and tokens.
 */
export function findBackSections(doc: NovaDocument): DocSection[] {
  const sections: DocSection[] = [];
  const n = doc.tokens.length;
  if (n === 0) return sections;
  const hs = doc.headings;
  let backMatterStarted = false;
  let coveredUntil = -1;

  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    if (h.startToken < coveredUntil) continue; // inside the previous section
    let kind = classifyHeading(h.title);
    if (kind === 'comments') {
      if (h.startToken < MIN_COMMENTS_TOKEN) kind = null;
    } else if (kind) {
      if (!isPlausibleBackMatter(doc, i)) kind = null;
    } else if (backMatterStarted && LETTERED_RE.test(h.title.trim())) {
      kind = 'appendix';
    }
    if (!kind) continue;

    let end = n;
    for (let j = i + 1; j < hs.length; j++) {
      if (hs[j].level <= h.level) {
        end = hs[j].startToken;
        break;
      }
    }
    if (end <= h.startToken) continue;
    if (kind !== 'comments') backMatterStarted = true;
    coveredUntil = end;
    sections.push({
      id: `${kind}:${h.startToken}`,
      kind,
      title: h.title.trim(),
      startToken: h.startToken,
      endToken: end,
      words: countWords(doc, h.startToken, end),
    });
  }
  return mergeAdjacentAppendices(sections);
}

/** "Appendix C Error bars" or "C Error bars" -> "C" */
const APPENDIX_LETTER_RE = /^(?:[Aa]ppendix\s+)?([A-Z])(?:[.\s]|$)/

/**
 * Back-to-back appendix sections ("Appendices", "Appendix A", "Appendix B", ...) become one
 * entry, so the end-of-text chooser and the collapsed stubs stay short. Acknowledgements
 * and similar only merge when they directly follow another appendix section.
 */
function mergeAdjacentAppendices(sections: DocSection[]): DocSection[] {
  const out: DocSection[] = [];
  let run: DocSection[] = [];
  const flush = () => {
    if (run.length === 1) out.push(run[0]);
    else if (run.length > 1) {
      const letters = run
        .map((s) => APPENDIX_LETTER_RE.exec(s.title)?.[1])
        .filter((l): l is string => !!l);
      const range = letters.length >= 2 ? ` (${letters[0]}–${letters[letters.length - 1]})` : '';
      out.push({
        id: run[0].id,
        kind: 'appendix',
        title: range ? `Appendices${range}` : `${run[0].title} and ${run.length - 1} more`,
        startToken: run[0].startToken,
        endToken: run[run.length - 1].endToken,
        words: run.reduce((n, s) => n + s.words, 0),
      });
    }
    run = [];
  };
  for (const sec of sections) {
    const prev = run[run.length - 1];
    if (sec.kind === 'appendix' && (!prev || prev.endToken === sec.startToken)) {
      run.push(sec);
      continue;
    }
    flush();
    if (sec.kind === 'appendix') run.push(sec);
    else out.push(sec);
  }
  flush();
  return out;
}

export function sectionAt(sections: readonly DocSection[], index: number): DocSection | null {
  for (const sec of sections) {
    if (index >= sec.startToken && index < sec.endToken) return sec;
  }
  return null;
}
