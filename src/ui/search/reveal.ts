/**
 * Showing a token range from search results and hover cards ("Go to").
 *
 * view: look only (engine.peek); the line focus, cursor and reading position stay.
 * seek: Reader still only looks; paced modes move the cursor (engine.navigate).
 * A collapsed section that holds the target is expanded first.
 */
import type { DocSection, IReaderEngine, JumpReason } from '../../shared/types';
import type { StageHandleRef } from '../stage-handle';

export function hiddenSectionAt(engine: IReaderEngine, token: number): DocSection | null {
  return engine.hiddenSections.value.find((s) => token >= s.startToken && token < s.endToken) ?? null;
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Scrolls the text stage so the range is in view (at about 30 % of the height),
 * leaving it alone when it is already comfortably visible. Stand-in for the stage's
 * own handling of engine.viewRequest, used only while peek leaves no request.
 */
export function scrollTokensIntoView(stageRef: StageHandleRef, start: number, end: number): boolean {
  const range = stageRef.current?.rangeForTokens(start, end);
  if (!range) return false;
  const node = range.startContainer;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const scroller = el?.closest<HTMLElement>('.nova-prose-scroller');
  if (!scroller) return false;
  const rect = range.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const margin = view.height * 0.15;
  if (rect.top >= view.top + margin && rect.bottom <= view.bottom - margin) return true;
  const top = Math.max(0, scroller.scrollTop + rect.top - view.top - view.height * 0.3);
  scroller.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  return true;
}

export interface RevealOptions {
  engine: IReaderEngine;
  stageRef: StageHandleRef;
  start: number;
  /** inclusive */
  end: number;
  reason: JumpReason;
  how: 'view' | 'seek';
}

export function revealTokens(opts: RevealOptions): void {
  const { engine, stageRef, start, end, reason, how } = opts;
  const section = hiddenSectionAt(engine, start);
  if (section) engine.expandSection(section.id);

  const run = () => {
    const mode = engine.mode.value;
    if (mode === 'rsvp' || (how === 'seek' && mode !== 'prose')) {
      engine.navigate(start, reason);
      return;
    }
    const before = engine.viewRequest.value?.seq;
    engine.peek(start, reason, { endToken: end });
    // Until the engine answers peek with a view request, scroll the stage here
    if (engine.viewRequest.value?.seq === before) scrollTokensIntoView(stageRef, start, end);
  };
  // An expanded section renders on the next frame
  if (section && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(run));
  } else {
    run();
  }
}
