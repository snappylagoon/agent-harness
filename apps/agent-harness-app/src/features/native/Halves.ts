// The native half of a plugin (docs/specs/2026-12-18-native-half-plan.md): code in the desktop shell the host cannot reach alone. Each half must tell the host
// it is there while the dock is on screen, with no action pending: the host offers no tool of the plugin until it does (computer use: `no_controller`).
// One bind machine per half. The window that owns the chats (the dock is on screen) binds, a window with none never does, so two windows do not compete.
//
//   Idle      + DockShown               -> Binding (attempt 1)
//   Binding   + Bound                   -> Bound            (an answer of an older attempt changes nothing)
//   Binding   + Failed                  -> Backoff (attempt n)
//   Backoff   + Timer                   -> Binding (attempt n + 1)
//   Binding / Backoff + DockHidden      -> Idle             (the attempt is stale)
//   Binding / Bound + BusReopened / HostRestarted -> Binding (attempt 1)
//   Bound     + DockHidden / Stop       -> Unbinding;  Unbinding + Unbound -> Idle
//   Idle / Binding / Backoff + Stop     -> Idle
//   every other pair                    -> the state stays

export const NativeHalfPhase = { Idle: "idle", Binding: "binding", Bound: "bound", Backoff: "backoff", Unbinding: "unbinding" } as const;
export type NativeHalfState =
  | { readonly phase: typeof NativeHalfPhase.Idle | typeof NativeHalfPhase.Bound | typeof NativeHalfPhase.Unbinding }
  | { readonly phase: typeof NativeHalfPhase.Binding; readonly attempt: number; readonly id: number }
  | { readonly phase: typeof NativeHalfPhase.Backoff; readonly attempt: number; readonly reason: string };

export const NativeHalfEvent = {
  DockShown: "dock_shown", Bound: "bound", Failed: "failed", Timer: "timer", DockHidden: "dock_hidden",
  BusReopened: "bus_reopened", HostRestarted: "host_restarted", Stop: "stop", Unbound: "unbound",
} as const;
export type NativeHalfEvent =
  | { readonly kind: typeof NativeHalfEvent.DockShown | typeof NativeHalfEvent.Timer | typeof NativeHalfEvent.BusReopened | typeof NativeHalfEvent.HostRestarted; readonly id: number }
  | { readonly kind: typeof NativeHalfEvent.Bound; readonly id: number }
  | { readonly kind: typeof NativeHalfEvent.Failed; readonly id: number; readonly reason: string }
  | { readonly kind: typeof NativeHalfEvent.DockHidden | typeof NativeHalfEvent.Stop | typeof NativeHalfEvent.Unbound };

const P = NativeHalfPhase;
const IDLE: NativeHalfState = { phase: P.Idle };

/** The legal transitions; any other pair leaves the state as it is. */
export function nextNativeHalfState(state: NativeHalfState, event: NativeHalfEvent): NativeHalfState {
  switch (event.kind) {
    case NativeHalfEvent.DockShown: return state.phase === P.Idle ? { phase: P.Binding, attempt: 1, id: event.id } : state;
    case NativeHalfEvent.Bound: return state.phase === P.Binding && state.id === event.id ? { phase: P.Bound } : state;
    case NativeHalfEvent.Failed: return state.phase === P.Binding && state.id === event.id ? { phase: P.Backoff, attempt: state.attempt, reason: event.reason } : state;
    case NativeHalfEvent.Timer: return state.phase === P.Backoff ? { phase: P.Binding, attempt: state.attempt + 1, id: event.id } : state;
    case NativeHalfEvent.DockHidden:
      return state.phase === P.Binding || state.phase === P.Backoff ? IDLE : state.phase === P.Bound ? { phase: P.Unbinding } : state;
    case NativeHalfEvent.BusReopened:
    case NativeHalfEvent.HostRestarted: return state.phase === P.Bound || state.phase === P.Binding ? { phase: P.Binding, attempt: 1, id: event.id } : state;
    case NativeHalfEvent.Stop: return state.phase === P.Bound ? { phase: P.Unbinding } : state.phase === P.Unbinding ? state : IDLE;
    case NativeHalfEvent.Unbound: return state.phase === P.Unbinding ? IDLE : state;
  }
}

/** The wait before the retry that follows failed attempt `attempt` (1, 2, ...): 1, 2, 4, 8 s, then 30 s for every later attempt. */
export const backoffMs = (attempt: number): number => (attempt >= 1 && attempt <= 4 ? 1000 * 2 ** (attempt - 1) : 30_000);

/** One native half: the plugin it serves, the call that binds it to the host (rejects when the bind fails) and the optional call that unbinds it. */
export interface NativeHalf { readonly id: string; readonly bind: () => Promise<void>; readonly unbind?: () => Promise<void> }

export interface NativeHalvesOptions {
  /** True while this window owns the chats (the dock is on screen). */
  readonly bindWhen: () => boolean;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  /** Where the first failure of an attempt series goes (default: `console.error`). */
  readonly log?: (message: string) => void;
}

export interface NativeHalves {
  /** Re-evaluate every half: bind when the window owns the chats (a half in backoff binds at once), do nothing otherwise. Call at open and after each reconnect. */
  start(): void;
  /** The dock came or went: bind, or abort and unbind. */
  dockChanged(): void;
  /** The bus closed or the host restarted: the host lost the controllers, so each half binds again at the next `start`. */
  lost(): void;
  /** Abort, clear the timers and wait for the unbind of each bound half. */
  stop(): Promise<void>;
  state(id: string): NativeHalfState;
}

interface Slot { state: NativeHalfState; running: boolean; timer: unknown; logged: boolean }

export function createNativeHalves(halves: readonly NativeHalf[], options: NativeHalvesOptions): NativeHalves {
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const log = options.log ?? ((message) => console.error(message));
  const slots = new Map<string, Slot>(halves.map((half) => [half.id, { state: IDLE, running: false, timer: undefined, logged: false }]));
  let counter = 0, stopped = false;
  const stopping = new Map<string, Promise<void>>();

  const clear = (slot: Slot): void => { if (slot.timer !== undefined) clearTimer(slot.timer); slot.timer = undefined; };
  const apply = (slot: Slot, event: NativeHalfEvent): NativeHalfState => (slot.state = nextNativeHalfState(slot.state, event));
  const unbind = (half: NativeHalf, slot: Slot): Promise<void> => {
    const run = (async () => {
      try { await half.unbind?.(); } catch { /* the host forgets a controller that is gone */ }
      apply(slot, { kind: NativeHalfEvent.Unbound });
      stopping.delete(half.id);
      if (!stopped) drive(half, slot);
    })();
    stopping.set(half.id, run);
    return run;
  };
  const launch = (half: NativeHalf, slot: Slot): void => {
    const state = slot.state;
    if (state.phase !== P.Binding) return;
    slot.running = true;
    const id = state.id;
    const current = (): boolean => slot.state.phase === P.Binding && slot.state.id === id;
    half.bind().then(
      () => {
        if (!current()) return;
        slot.running = false; slot.logged = false;
        apply(slot, { kind: NativeHalfEvent.Bound, id });
      },
      (error: unknown) => {
        if (!current()) return;
        slot.running = false;
        const reason = error instanceof Error ? error.message : String(error);
        const next = apply(slot, { kind: NativeHalfEvent.Failed, id, reason });
        if (next.phase !== P.Backoff) return;
        if (!slot.logged) { slot.logged = true; log(`native half ${half.id} did not bind: ${reason}`); }
        slot.timer = setTimer(() => {
          slot.timer = undefined;
          if (slot.state.phase !== P.Backoff) return;
          apply(slot, { kind: NativeHalfEvent.Timer, id: ++counter });
          launch(half, slot);
        }, backoffMs(next.attempt));
      },
    );
  };
  const drive = (half: NativeHalf, slot: Slot): void => {
    if (stopped) return;
    if (!options.bindWhen()) {
      if (slot.state.phase === P.Binding || slot.state.phase === P.Backoff || slot.state.phase === P.Bound) {
        const was = slot.state.phase;
        clear(slot); slot.running = false; slot.logged = false;
        apply(slot, { kind: NativeHalfEvent.DockHidden });
        if (was === P.Bound) void unbind(half, slot);
      }
      return;
    }
    switch (slot.state.phase) {
      case P.Idle: apply(slot, { kind: NativeHalfEvent.DockShown, id: ++counter }); launch(half, slot); break;
      case P.Backoff: clear(slot); apply(slot, { kind: NativeHalfEvent.Timer, id: ++counter }); launch(half, slot); break;
      case P.Binding: if (!slot.running) launch(half, slot); break;
      case P.Bound:
      case P.Unbinding: break;
    }
  };
  const each = (run: (half: NativeHalf, slot: Slot) => void): void => { for (const half of halves) run(half, slots.get(half.id)!); };

  return {
    start() { each(drive); },
    dockChanged() { each(drive); },
    lost() {
      if (stopped) return;
      each((_half, slot) => {
        const before = slot.state;
        apply(slot, { kind: NativeHalfEvent.BusReopened, id: ++counter });
        if (before.phase === P.Bound || before.phase === P.Binding) { clear(slot); slot.running = false; }
      });
    },
    async stop() {
      stopped = true;
      const waits: Promise<void>[] = [];
      each((half, slot) => {
        clear(slot); slot.running = false;
        const was = slot.state.phase;
        apply(slot, { kind: NativeHalfEvent.Stop });
        if (was === P.Bound) waits.push(unbind(half, slot));
        else { const pending = stopping.get(half.id); if (pending) waits.push(pending); }
      });
      await Promise.all(waits);
    },
    state: (id) => slots.get(id)?.state ?? IDLE,
  };
}
