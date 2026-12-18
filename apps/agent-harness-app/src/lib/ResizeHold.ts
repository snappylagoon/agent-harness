// The resize hold: one module-level fact, "a panel drag is in progress", shared by the drag handles (which set it) and by the layers whose
// work is wasted per frame during a drag (the dock layout, the native browser geometry, the terminal PTY size), which wait for it to end.
//
// States: Idle <-> Holding. `begin` and `end` are reference counted, so two overlapping drags (a rail and a dock sash) leave the hold on until
// both end. Events: `begin` (drag start), `end` (drag end, cancel, lost capture, blur). A listener gets the new state; on `Idle` it flushes
// the work it held back, once.
export const ResizeHoldState = { Idle: "idle", Holding: "holding" } as const;
export type ResizeHoldState = (typeof ResizeHoldState)[keyof typeof ResizeHoldState];

type Listener = (state: ResizeHoldState) => void;

/** What a drag resizes. `Center`: the left sidebar and the shell rail, which change the width of the center area (it is frozen meanwhile, `CenterFreeze.ts`). `Other`: any other drag (the right sidebar, a dock sash). */
export const ResizeHoldKind = { Other: "other", Center: "center" } as const;
export type ResizeHoldKind = (typeof ResizeHoldKind)[keyof typeof ResizeHoldKind];

let depth = 0;
let centerDepth = 0;
const listeners = new Set<Listener>();
const centerListeners = new Set<(active: boolean) => void>();

export function resizeHoldState(): ResizeHoldState {
  return depth > 0 ? ResizeHoldState.Holding : ResizeHoldState.Idle;
}

export function isResizeHolding(): boolean {
  return depth > 0;
}

export function isCenterResizing(): boolean {
  return centerDepth > 0;
}

function emitCenter(): void {
  const active = centerDepth > 0;
  for (const listener of [...centerListeners]) {
    listener(active);
  }
}

function emit(): void {
  const state = resizeHoldState();
  for (const listener of [...listeners]) {
    listener(state);
  }
}

/** A drag starts (`kind` defaults to `Other`). Returns the one `end` for it: calling it twice ends the hold once. A `Center` drag also marks the center as resizing, after the hold begins and before it ends. */
export function beginResizeHold(kind: ResizeHoldKind = ResizeHoldKind.Other): () => void {
  depth += 1;
  if (depth === 1) {
    emit();
  }
  const center = kind === ResizeHoldKind.Center;
  if (center) {
    centerDepth += 1;
    if (centerDepth === 1) {
      emitCenter();
    }
  }
  let ended = false;
  return () => {
    if (ended) {
      return;
    }
    ended = true;
    if (center) {
      centerDepth = Math.max(0, centerDepth - 1);
      if (centerDepth === 0) {
        emitCenter();
      }
    }
    depth = Math.max(0, depth - 1);
    if (depth === 0) {
      emit();
    }
  };
}

/** Run `listener` when a `Center` drag starts (true) and when the last one ends (false). Returns the unsubscribe. */
export function subscribeCenterResize(listener: (active: boolean) => void): () => void {
  centerListeners.add(listener);
  return () => {
    centerListeners.delete(listener);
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
  centerDepth = 0;
  listeners.clear();
  centerListeners.clear();
}
