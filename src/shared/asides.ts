/**
 * "Dim asides": which tokens sit inside (or are the delimiters of) a parenthetical, a
 * quotation or a dash aside, so the laid-out text can grey them out.
 *
 * Works from the context the assembler already stores on each token: `cueContext` (every
 * open delimiter before the token, quotes included) and, for documents saved before v3,
 * `parenContext` (brackets and paired dashes only, so quotes are simply not detected there).
 */
import { TokenFlag, type Token } from './types';

export type AsideKind = 'parens' | 'quotes' | 'dashes';
export const ASIDE_KINDS: readonly AsideKind[] = ['parens', 'quotes', 'dashes'];

const OPEN_BRACKETS = new Set(['(', '[', '{']);
const OPEN_QUOTES = new Set(['“', '‘', '"']);
const DASH_MARKS = new Set(['–', '—']);

function kindOf(ch: string): AsideKind | null {
  if (OPEN_BRACKETS.has(ch)) return 'parens';
  if (OPEN_QUOTES.has(ch)) return 'quotes';
  if (DASH_MARKS.has(ch)) return 'dashes';
  return null;
}

function contextOf(tok: Token): readonly string[] {
  return tok.cueContext ?? tok.parenContext ?? [];
}

/** How many targeted asides enclose this context */
function depthIn(ctx: readonly string[], targets: ReadonlySet<AsideKind>): number {
  let n = 0;
  for (const ch of ctx) {
    const k = kindOf(ch);
    if (k && targets.has(k)) n++;
  }
  return n;
}

/**
 * Nesting level (0 = not in a targeted aside) of token `i`. A token counts when it is
 * inside an aside, or opens one (the next token in the block is inside it), or is a
 * one-word aside like `(1)` or `“so-called”`, so the delimiters dim with the words.
 */
export function asideLevel(tokens: readonly Token[], i: number, targets: ReadonlySet<AsideKind>): number {
  const tok = tokens[i];
  if (!tok || targets.size === 0) return 0;
  if (tok.flags & TokenFlag.InspectableMedia) return 0;
  const inside = depthIn(contextOf(tok), targets);
  const next = tokens[i + 1];
  const opensInto = next && next.blockId === tok.blockId ? depthIn(contextOf(next), targets) : 0;
  let level = Math.max(inside, opensInto);
  // Brackets inside a formula or code, like d(sᵢ,s₀) or f(x), are not asides
  if (level === 0 && (tok.flags & (TokenFlag.Math | TokenFlag.Code)) === 0) {
    // One-word asides open and close inside the token itself
    const ownParen = tok.parenDepth > (tok.parenContext?.length ?? 0);
    if (ownParen) {
      const kind: AsideKind = tok.flags & TokenFlag.PairedDash ? 'dashes' : 'parens';
      if (targets.has(kind)) level = 1;
    }
    if (level === 0 && targets.has('quotes') && /[“‘"].*[”’"]/.test(tok.display)) level = 1;
  }
  return level;
}

/** Runs of consecutive tokens at the same (non-zero) level, capped at `maxLevel`, within [from, to) */
export function asideRuns(
  tokens: readonly Token[],
  from: number,
  to: number,
  targets: ReadonlySet<AsideKind>,
  maxLevel = 3,
): { start: number; end: number; level: number }[] {
  const runs: { start: number; end: number; level: number }[] = [];
  if (targets.size === 0) return runs;
  let cur: { start: number; end: number; level: number } | null = null;
  for (let i = from; i < to; i++) {
    const level = Math.min(maxLevel, asideLevel(tokens, i, targets));
    const sameBlock = cur && tokens[cur.end]?.blockId === tokens[i].blockId;
    if (level > 0 && cur && cur.level === level && cur.end === i - 1 && sameBlock) {
      cur.end = i;
    } else {
      if (cur) runs.push(cur);
      cur = level > 0 ? { start: i, end: i, level } : null;
    }
  }
  if (cur) runs.push(cur);
  return runs;
}
