import type { BackEntry, JumpReason, ViewAnchor, ViewRequest } from '../../src/shared/types';
import type { ReaderEngine } from '../../src/engine/reader-engine';

/**
 * Reader-stage tests need view-only jumps before the engine stream fills in
 * peek / goBack. This installs the contract's semantics (A4) on one engine instance:
 * peek pushes { anchor from the stage's provider, reason, fromToken } and asks the
 * stage to show `token`; goBack pops and asks the stage to restore the anchor and
 * flash the origin. Delete once ReaderEngine implements them itself.
 */
export function installContractPeek(engine: ReaderEngine): void {
  const e = engine as unknown as {
    _backStack: { value: readonly BackEntry[] };
    _viewRequest: { value: ViewRequest | null };
    viewAnchorProvider: (() => ViewAnchor | null) | null;
    peek: ReaderEngine['peek'];
    goBack: ReaderEngine['goBack'];
  };
  let seq = 1000;
  e.peek = (token: number, reason: JumpReason, opts?: { endToken?: number; fromToken?: number }) => {
    const anchor = e.viewAnchorProvider?.() ?? { token: engine.displayIndex.value, offsetPx: 0 };
    e._backStack.value = [...e._backStack.value, { anchor, reason, fromToken: opts?.fromToken }];
    e._viewRequest.value = { seq: ++seq, type: 'peek', token, endToken: opts?.endToken, flashToken: token };
  };
  e.goBack = () => {
    const stack = e._backStack.value;
    const entry = stack[stack.length - 1];
    if (!entry) return null;
    e._backStack.value = stack.slice(0, -1);
    e._viewRequest.value = {
      seq: ++seq,
      type: 'restore',
      token: entry.anchor.token,
      anchor: entry.anchor,
      flashToken: entry.fromToken,
    };
    return entry;
  };
}
