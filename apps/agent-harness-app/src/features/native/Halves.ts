// The native half of a plugin (docs/specs/2026-12-18-native-half-plan.md): code in the desktop shell the host cannot reach alone. Each half must tell the host
// it is there at start and after each bus reconnect, with no action pending: the host offers no tool of the plugin until it does (computer use: `no_controller`).
// One state union and one reducer per half; the window that owns the chats binds, a window with none never does, so two windows do not compete.

export const NativeHalfPhase = { Unbound: "unbound", Binding: "binding", Bound: "bound", Failed: "failed" } as const;
export type NativeHalfState =
  | { readonly phase: typeof NativeHalfPhase.Unbound | typeof NativeHalfPhase.Binding | typeof NativeHalfPhase.Bound }
  | { readonly phase: typeof NativeHalfPhase.Failed; readonly reason: string };

export const NativeHalfEvent = { Start: "start", Bound: "bound", Failed: "failed", Lost: "lost", Stop: "stop" } as const;
export type NativeHalfEvent =
  | { readonly kind: typeof NativeHalfEvent.Start | typeof NativeHalfEvent.Bound | typeof NativeHalfEvent.Lost | typeof NativeHalfEvent.Stop }
  | { readonly kind: typeof NativeHalfEvent.Failed; readonly reason: string };

const P = NativeHalfPhase;
/** The legal transitions; any other event leaves the state as it is (a stale answer of an old bind changes nothing). */
export function nextNativeHalfState(state: NativeHalfState, event: NativeHalfEvent): NativeHalfState {
  switch (event.kind) {
    case NativeHalfEvent.Start: return state.phase === P.Unbound || state.phase === P.Failed ? { phase: P.Binding } : state;
    case NativeHalfEvent.Bound: return state.phase === P.Binding ? { phase: P.Bound } : state;
    case NativeHalfEvent.Failed: return state.phase === P.Binding ? { phase: P.Failed, reason: event.reason } : state;
    case NativeHalfEvent.Lost:
    case NativeHalfEvent.Stop: return { phase: P.Unbound };
  }
}

/** One native half: the plugin it serves and the call that binds it to the host. `bind` rejects when the bind fails. */
export interface NativeHalf { readonly id: string; readonly bind: () => Promise<void> }

export interface NativeHalves {
  /** Bind every half that is not bound, when this window owns the chats. Call at open and after each reconnect. */
  start(): void;
  /** The bus closed: the host lost the controllers, so each half binds again at the next `start`. */
  lost(): void;
  stop(): void;
  state(id: string): NativeHalfState;
}

export function createNativeHalves(halves: readonly NativeHalf[], options: { readonly bindWhen: () => boolean }): NativeHalves {
  const states = new Map<string, NativeHalfState>(halves.map((half) => [half.id, { phase: P.Unbound }]));
  const generations = new Map<string, number>(halves.map((half) => [half.id, 0]));
  let stopped = false;
  const apply = (id: string, event: NativeHalfEvent): NativeHalfState => {
    const next = nextNativeHalfState(states.get(id) ?? { phase: P.Unbound }, event);
    states.set(id, next);
    return next;
  };
  return {
    start() {
      if (stopped || !options.bindWhen()) return;
      for (const half of halves) {
        // only a real move into `binding` starts a bind: a half that is binding or bound is left alone
        const was = states.get(half.id)?.phase;
        if (was === P.Binding || was === P.Bound) continue;
        apply(half.id, { kind: NativeHalfEvent.Start });
        const generation = (generations.get(half.id) ?? 0) + 1;
        generations.set(half.id, generation);
        const current = (): boolean => !stopped && generations.get(half.id) === generation;
        half.bind().then(
          () => { if (current()) apply(half.id, { kind: NativeHalfEvent.Bound }); },
          (error: unknown) => { if (current()) apply(half.id, { kind: NativeHalfEvent.Failed, reason: error instanceof Error ? error.message : String(error) }); },
        );
      }
    },
    lost() { for (const half of halves) { generations.set(half.id, (generations.get(half.id) ?? 0) + 1); apply(half.id, { kind: NativeHalfEvent.Lost }); } },
    stop() { stopped = true; for (const half of halves) apply(half.id, { kind: NativeHalfEvent.Stop }); },
    state: (id) => states.get(id) ?? { phase: P.Unbound },
  };
}
