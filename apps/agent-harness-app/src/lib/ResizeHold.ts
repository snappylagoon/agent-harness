// The resize hold: one module-level fact, "a panel drag is in progress", shared by the drag handles (which set it) and by the layers whose
// work cannot follow a drag live: the native browser geometry (a native webview is not laid out by CSS), the terminal PTY size (one IPC per frame
// is waste) and the persistence of the dock layout. They wait for the hold to end. The page itself (sidebars, center, dock) does NOT wait: it
// reflows live from one CSS variable, and the dock is laid out once per frame (`features/layout/SyncResize.ts`).
//
// States: Idle <-> Holding. `begin` and `end` are reference counted, so two overlapping drags (a rail and a dock sash) leave the hold on until
// both end. Events: `begin` (drag start), `end` (drag end, cancel, lost capture, blur). A listener gets the new state; on `Idle` it flushes
// the work it held back, once.
export const ResizeHoldState = { Idle: "idle", Holding: "holding" } as const;
export type ResizeHoldState = (typeof ResizeHoldState)[keyof typeof ResizeHoldState];

type Listener = (state: ResizeHoldState) => void;

let depth = 0;
const listeners = new Set<Listener>();

export function resizeHoldState(): ResizeHoldState {
  return depth > 0 ? ResizeHoldState.Holding : ResizeHoldState.Idle;
}

export function isResizeHolding(): boolean {
  return depth > 0;
}

function emit(): void {
  const state = resizeHoldState();
  for (const listener of [...listeners]) {
    listener(state);
  }
}

/** A drag starts. Returns the one `end` for it: calling it twice ends the hold once. */
export function beginResizeHold(): () => void {
  depth += 1;
  if (depth === 1) {
    emit();
  }
  let ended = false;
  return () => {
    if (ended) {
      return;
    }
    ended = true;
    depth = Math.max(0, depth - 1);
    if (depth === 0) {
      emit();
    }
  };
}

/** Run `listener` on each change of the hold. Returns the unsubscribe. */
export function subscribeResizeHold(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset for tests. */
export function resetResizeHoldForTests(): void {
  depth = 0;
  listeners.clear();
}
