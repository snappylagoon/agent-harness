import { isResizeHolding, ResizeHoldState, subscribeResizeHold } from "./ResizeHold";

export const HoldGateKind = { Idle: "idle", Holding: "holding", Flushing: "flushing" } as const;
export type HoldGateKind = (typeof HoldGateKind)[keyof typeof HoldGateKind];
export type HoldGateState = { readonly kind: typeof HoldGateKind.Idle } | { readonly kind: typeof HoldGateKind.Holding; readonly dirty: boolean } | { readonly kind: typeof HoldGateKind.Flushing };

export const HoldGateEvent = { Begin: "begin", End: "end", Request: "request", Flushed: "flushed" } as const;
export type HoldGateEvent = (typeof HoldGateEvent)[keyof typeof HoldGateEvent];

export const IDLE_GATE: HoldGateState = { kind: HoldGateKind.Idle };

export function holdGateTransition(state: HoldGateState, event: HoldGateEvent): { readonly state: HoldGateState; readonly run: boolean } {
  switch (state.kind) {
    case HoldGateKind.Idle:
      if (event === HoldGateEvent.Request) return { state, run: true };
      if (event === HoldGateEvent.Begin) return { state: { kind: HoldGateKind.Holding, dirty: false }, run: false };
      return { state, run: false };
    case HoldGateKind.Holding:
      if (event === HoldGateEvent.Request) return { state: { kind: HoldGateKind.Holding, dirty: true }, run: false };
      if (event === HoldGateEvent.End) return state.dirty ? { state: { kind: HoldGateKind.Flushing }, run: true } : { state: IDLE_GATE, run: false };
      return { state, run: false };
    case HoldGateKind.Flushing:
      if (event === HoldGateEvent.Request) return { state, run: true };
      if (event === HoldGateEvent.Flushed) return { state: IDLE_GATE, run: false };
      if (event === HoldGateEvent.Begin) return { state: { kind: HoldGateKind.Holding, dirty: false }, run: false };
      return { state, run: false };
  }
}

export type HoldGate = { request(): void; state(): HoldGateState; dispose(): void };

export function createHoldGate(work: () => void): HoldGate {
  let state: HoldGateState = isResizeHolding() ? { kind: HoldGateKind.Holding, dirty: false } : IDLE_GATE;
  const send = (event: HoldGateEvent): void => {
    const next = holdGateTransition(state, event);
    state = next.state;
    if (!next.run) return;
    try {
      work();
    } finally {
      if (state.kind === HoldGateKind.Flushing) state = holdGateTransition(state, HoldGateEvent.Flushed).state;
    }
  };
  const unsubscribe = subscribeResizeHold((hold) => send(hold === ResizeHoldState.Holding ? HoldGateEvent.Begin : HoldGateEvent.End));
  return { request: () => send(HoldGateEvent.Request), state: () => state, dispose: unsubscribe };
}

export function frameCoalescer(fn: () => void): { schedule(): void; cancel(): void } {
  let handle: number | undefined;
  return {
    schedule() {
      if (handle !== undefined) return;
      handle = requestAnimationFrame(() => {
        handle = undefined;
        fn();
      });
    },
    cancel() {
      if (handle !== undefined) cancelAnimationFrame(handle);
      handle = undefined;
    },
  };
}
