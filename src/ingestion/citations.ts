import { AUTHOR_PARTICLES, NON_AUTHOR_WORDS } from '../shared/constants';
import { TokenFlag, type Token } from '../shared/types';
import { computeOrp, supFollowsProse } from './tokenizer';

const SIGNAL_PREFIX_RE =
  /^(?:(?:for\s+(?:a\s+)?(?:review|overview|example|discussion|instance|details|more),?\s*)?(?:see\s+also|see|cf\.|e\.g\.?,?|i\.e\.?,?|compare|following|adapted\s+from|cited\s+in|reviewed\s+in|discussed\s+in|as\s+in|esp\.|notably|inter\s+alia|but\s+see|contra|after)\s+)+/i;

const YEAR_PART_RE =
  /^(?:(?:1[5-9]\d{2}|20\d{2})[a-z]?(?:\s*[-–—]\s*(?:1[5-9]\d{2}|20\d{2})[a-z]?)?(?:\s*,\s*(?:(?:1[5-9]\d{2}|20\d{2})[a-z]?|[a-z]))*|n\.d\.|in\s+press|forthcoming|to\s+appear|submitted|unpublished)(?:\s*[,:]\s*(?:(?:pp?\.?|pages?|ch(?:ap)?\.?|sec(?:t)?\.?|§+|fig\.?|table|eq\.?|vol\.?|no\.?|para\.?|fn\.?)\s*)?[\dA-Za-z–—\-.,\s]{1,20})?$/i;

const SUP_CITATION_RE =
  /^(?:\[(?:\d{1,4}(?:\s*[-–—,;/]\s*\d{1,4})*|[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?)\]|\d{1,3}(?:\s*[-–—,]\s*\d{1,3})+|\d{1,3})[.,;:!?]*$/;

const MATH_OP_TAIL_RE = /[=+\-*/×÷^<>∈≤≥≈]$/;

/**
 * Numbered references ([1], [1, 2], [1–4]) count up from 1. A zero, a repeat or a
 * backwards range ([0, 1], [64, 64]) is an interval, a shape or an index instead.
 */
function isReferenceNumberList(inner: string): boolean {
  if (!/^\d{1,4}(?:\s*[-–—,;]\s*\d{1,4})*$/.test(inner)) return false;
  const numbers = inner.split(/[^\d]+/).map(Number);
  if (numbers.includes(0) || new Set(numbers).size !== numbers.length) return false;
  const ranges = inner.match(/\d+\s*[-–—]\s*\d+/g) ?? [];
  return ranges.every((range) => {
    const [from, to] = range.split(/[^\d]+/).map(Number);
    return from < to;
  });
}

/** `word[12]` is a reference; `x[3]`, `arr2[1]`, `myList[2]` are indexing */
function isPlainWord(prefix: string): boolean {
  const core = prefix.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, '');
  return /^\p{L}[\p{L}'’-]+$/u.test(core) && !/\p{Ll}\p{Lu}/u.test(core);
}

function isAuthorList(str: string): boolean {
  const trimmed = str.replace(/,\s*$/, '').trim();
  if (!trimmed || trimmed.length > 90) return false;
  const parts = trimmed.split(/\s+/);
  if (parts.length === 0 || parts.length > 12) return false;

  let hasCapAuthor = false;
  const firstBare = parts[0].replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (parts.length === 1 && NON_AUTHOR_WORDS.has(firstBare)) return false;

  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    const bare = w.replace(/^['"‘“]+|[.,;:'"’”]+$/g, '');
    if (!bare) continue;
    const lower = bare.toLowerCase();
    if (AUTHOR_PARTICLES.has(lower) || AUTHOR_PARTICLES.has(w.toLowerCase())) {
      if (i === 0 && (lower === 'of' || lower === 'the' || lower === 'for' || lower === 'and' || lower === '&')) {
        return false;
      }
      continue;
    }
    if (/^(?:[A-Z\u00C0-\u00DE]|(?:d'|l'|al-|el-)[A-Z\u00C0-\u00DE])/.test(bare)) {
      if (parts.length === 1 && NON_AUTHOR_WORDS.has(lower)) return false;
      hasCapAuthor = true;
      continue;
    }
    return false;
  }
  return hasCapAuthor;
}

function isAuthorYearSegment(seg: string, inList: boolean): boolean {
  const s = seg.trim().replace(SIGNAL_PREFIX_RE, '').trim();
  if (!s) return false;
  const m = s.match(
    /^(.*?)(?:,\s*|\s+)((?:(?:1[5-9]\d{2}|20\d{2})[a-z]?|n\.d\.|in\s+press|forthcoming|to\s+appear|submitted|unpublished)(?=\s|[,:;)]|$).*)$/i,
  );
  if (!m) return false;
  const authorPart = m[1].trim();
  const yearPart = m[2].trim();
  if (!YEAR_PART_RE.test(yearPart)) return false;
  if (!isAuthorList(authorPart)) return false;
  // A bare "Name 2020" could as well be (Windows 2000) or (New York 2020): it needs a
  // comma before the year, an "et al." / "and", or company (other segments in the span).
  return inList || /,\s*$/.test(s.slice(0, s.length - yearPart.length)) || /\b(?:et\s+al|and)\b|&/i.test(authorPart);
}

function isPrevTokenAuthor(prevToken: string | null): boolean {
  if (!prevToken) return false;
  const bare = prevToken.replace(/^[^a-zA-Z\u00C0-\u024F]+|[^a-zA-Z\u00C0-\u024F.]+$/g, '');
  if (!bare) return false;
  if (/^al\.?$/i.test(bare)) return true;
  if (!/^[A-Z\u00C0-\u00DE]/.test(bare)) return false;
  const clean = bare.replace(/['’]s$/i, '').replace(/\.$/, '').toLowerCase();
  if (NON_AUTHOR_WORDS.has(clean)) return false;
  return true;
}

function isCitationSpan(
  openChar: '(' | '[',
  innerText: string,
  prevToken: string | null,
  mathContext: boolean,
): boolean {
  const inner = innerText.trim();
  if (!inner || inner.length > 260) return false;

  if (openChar === '[') {
    // IEEE / Vancouver / Wikipedia numeric: [1], [1, 2], [1–4]
    if (/^\d/.test(inner)) return !mathContext && isReferenceNumberList(inner);
    // BibTeX / alpha keys: [Chr24], [VSP+17, BMR+20]
    if (
      /^[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?(?:\s*[,;]\s*[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?)*$/.test(
        inner,
      )
    ) {
      return true;
    }
    // Author-year inside brackets: [Christiano, 2024; Wu et al., 2021]
    const segs = inner.split(/\s*;\s*/).filter(Boolean);
    return segs.length > 0 && segs.every((seg) => isAuthorYearSegment(seg, segs.length > 1));
  }

  // openChar === '('. Bare numbers in parentheses, (1, 2) or (3-5), are left alone:
  // they are far more often tuples, intervals or equation numbers than references.
  // Narrative year-only citation after an author: Author (2024), Wu et al. (2021)
  if (YEAR_PART_RE.test(inner) && isPrevTokenAuthor(prevToken)) return true;
  // Author-year (single or semicolon-separated). MLA author-page, (Smith 42), is left
  // alone too: it reads the same as (Claude 3) or (Windows 11).
  const segs = inner.split(/\s*;\s*/).filter(Boolean);
  return segs.length > 0 && segs.every((seg) => isAuthorYearSegment(seg, segs.length > 1));
}

function joinSpanTokens(tokens: Token[], start: number, end: number): string {
  let out = '';
  for (let k = start; k <= end; k++) {
    const t = tokens[k].strippedDisplay ?? tokens[k].display;
    const prev = k > start ? tokens[k - 1].strippedDisplay ?? tokens[k - 1].display : '';
    if (k > start && t !== '\u2013' && t !== '\u2014' && prev !== '\u2013' && prev !== '\u2014') {
      out += ' ';
    }
    out += t;
  }
  return out;
}

function setStrippedDisplay(token: Token, stripped: string): void {
  token.strippedDisplay = stripped;
  const orp = computeOrp(stripped);
  token.strippedOrpOffset = orp.orpOffset;
  token.strippedOrpLength = orp.orpLength;
}

export function markCitations(tokens: Token[]): void {
  const n = tokens.length;

  // Pass 1: Standalone or pre-stripped superscript/footnote tokens
  for (let k = 0; k < n; k++) {
    const tok = tokens[k];
    if (tok.strippedDisplay !== null) {
      if (tok.strippedOrpOffset === undefined || tok.strippedOrpLength === undefined) {
        setStrippedDisplay(tok, tok.strippedDisplay);
      }
      continue;
    }

    if ((tok.flags & TokenFlag.Sup) !== 0 && (tok.flags & TokenFlag.InspectableMedia) === 0) {
      const trimmed = tok.display.trim();
      const prevDisplay = k > 0 && tokens[k - 1].blockId === tok.blockId ? tokens[k - 1].display : '';
      // A bare number is an exponent after a digit, a symbol or a unit (10 ⁶, m ²)
      const looksLikeReference =
        trimmed.startsWith('[') || prevDisplay === '' || supFollowsProse(prevDisplay);
      if (
        (tok.footnoteId !== null && trimmed.length <= 16) ||
        (SUP_CITATION_RE.test(trimmed) && !MATH_OP_TAIL_RE.test(prevDisplay) && looksLikeReference)
      ) {
        tok.flags |= TokenFlag.Citation;
      }
    }
  }

  // Pass 2: Parenthetical (...) and bracketed [...] citation spans (standalone & attached)
  const MAX_SPAN = 30;
  let i = 0;
  while (i < n) {
    const tokI = tokens[i];
    if ((tokI.flags & (TokenFlag.Citation | TokenFlag.InspectableMedia)) !== 0) {
      i++;
      continue;
    }

    const raw = tokI.strippedDisplay ?? tokI.display;
    const openMatch = raw.match(/^([^(\[]*)([(\[])/);
    if (!openMatch) {
      i++;
      continue;
    }

    const prefix = openMatch[1];
    const openChar = openMatch[2] as '(' | '[';
    const closeChar = openChar === '(' ? ')' : ']';
    const hasWordPrefix = /[\p{L}\p{N}]/u.test(prefix);

    // Attached '(' to a word (e.g. fn(1)) is not a citation, nor is an index on an
    // identifier (x[3], arr2[0]) or anything inside code
    if (
      hasWordPrefix &&
      (openChar !== '[' || !isPlainWord(prefix) || (tokI.flags & (TokenFlag.Code | TokenFlag.Math)) !== 0)
    ) {
      i++;
      continue;
    }

    let depth = 0;
    let closeTokIdx = -1;
    let closeCharIdx = -1;
    const limit = Math.min(n - 1, i + MAX_SPAN);
    for (let j = i; j <= limit; j++) {
      if (tokens[j].blockId !== tokI.blockId) break;
      const s = tokens[j].strippedDisplay ?? tokens[j].display;
      const startPos = j === i ? prefix.length : 0;
      for (let c = startPos; c < s.length; c++) {
        if (s[c] === openChar) depth++;
        else if (s[c] === closeChar) {
          depth--;
          if (depth === 0) {
            closeTokIdx = j;
            closeCharIdx = c;
            break;
          }
        }
      }
      if (closeTokIdx !== -1) break;
    }

    if (closeTokIdx === -1) {
      i++;
      continue;
    }

    let inner = '';
    if (closeTokIdx === i) {
      inner = raw.slice(prefix.length + 1, closeCharIdx);
    } else {
      const firstPart = raw.slice(prefix.length + 1);
      const lastRaw = tokens[closeTokIdx].strippedDisplay ?? tokens[closeTokIdx].display;
      const lastPart = lastRaw.slice(0, closeCharIdx);
      const midPart = closeTokIdx > i + 1 ? joinSpanTokens(tokens, i + 1, closeTokIdx - 1) : '';
      const parts = [firstPart];
      if (midPart) parts.push(midPart);
      if (lastPart) parts.push(lastPart);
      inner = parts.join(' ').replace(/\s*([\u2013\u2014])\s*/g, '$1');
    }

    const before = i > 0 && tokens[i - 1].blockId === tokI.blockId ? tokens[i - 1] : null;
    const prevTok = hasWordPrefix ? prefix : before ? before.display : null;
    // Right after a formula, code or an operator ("x ∈ [1, 5]", "= [2, 3]") it is maths
    const mathContext =
      !hasWordPrefix &&
      before !== null &&
      ((before.flags & (TokenFlag.Math | TokenFlag.Code)) !== 0 || MATH_OP_TAIL_RE.test(before.display));

    if (isCitationSpan(openChar, inner, prevTok, mathContext)) {
      const isAttachedToWord = prefix.length > 0 && (hasWordPrefix || openChar === '[');
      if (isAttachedToWord) {
        const lastRaw = tokens[closeTokIdx].strippedDisplay ?? tokens[closeTokIdx].display;
        const suffix = lastRaw.slice(closeCharIdx + 1);
        setStrippedDisplay(tokI, prefix + suffix);
        if (closeTokIdx > i) {
          if ((tokens[closeTokIdx].flags & TokenFlag.SentenceEnd) !== 0) {
            tokI.flags |= TokenFlag.SentenceEnd;
          }
          if ((tokens[closeTokIdx].flags & TokenFlag.ClauseEnd) !== 0) {
            tokI.flags |= TokenFlag.ClauseEnd;
          }
          if ((tokens[closeTokIdx].flags & TokenFlag.BlockEnd) !== 0) {
            tokI.flags |= TokenFlag.BlockEnd;
          }
        }
        for (let k = i + 1; k <= closeTokIdx; k++) {
          tokens[k].flags |= TokenFlag.Citation;
        }
      } else {
        for (let k = i; k <= closeTokIdx; k++) {
          tokens[k].flags |= TokenFlag.Citation;
        }
      }
      i = closeTokIdx + 1;
      continue;
    }

    i++;
  }
}
