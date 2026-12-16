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
  const { engine, start, end, reason, how } = opts;
  const section = hiddenSectionAt(engine, start);
  if (section) engine.expandSection(section.id);

  const run = () => {
    const mode = engine.mode.value;
    if (mode === 'rsvp' || (how === 'seek' && mode !== 'prose')) {
      engine.navigate(start, reason);
      return;
    }
    // The stage answers the engine's view request: scroll, flash, keep the line
    engine.peek(start, reason, { endToken: end });
  };
  // An expanded section renders on the next frame
  if (section && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(run));
  } else {
    run();
  }
}
