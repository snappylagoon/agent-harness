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

export function subscribeResizeHold(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetResizeHoldForTests(): void {
  depth = 0;
  listeners.clear();
}
