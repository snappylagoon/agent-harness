import { assertNever } from "@agent-harness/client-sdk";
import type { Connection } from "./connection/Connect";
import type { SidecarStatus } from "./sidecar/Manager";

// The phases of the start-up as one value and one transition function: Connecting -> Ready | Failed, Ready -> Failed (the engine died
// after it was up), Ready -> Restarting -> Ready (the engine hands over to an updated one: the same client follows the new endpoint) or Failed (no
// endpoint in time), Failed or Ready -> Connecting (Try again, or a new plan). Boot renders the state and feeds events; it keeps no other flag.

export const BootPhase = { Connecting: "connecting", Ready: "ready", Restarting: "restarting", Failed: "failed" } as const;
export type BootPhase = (typeof BootPhase)[keyof typeof BootPhase];

export type BootState =
  | { readonly phase: typeof BootPhase.Connecting; readonly step: string }
  | { readonly phase: typeof BootPhase.Ready; readonly connection: Connection }
  | { readonly phase: typeof BootPhase.Restarting; readonly connection: Connection; readonly message: string }
  | { readonly phase: typeof BootPhase.Failed; readonly message: string; readonly log: readonly string[] };

export const BootEventKind = { Retry: "retry", Progress: "progress", Connected: "connected", ConnectFailed: "connect_failed", Restarting: "restarting", Rebound: "rebound" } as const;
export type BootEventKind = (typeof BootEventKind)[keyof typeof BootEventKind];

export type BootEvent =
  | { readonly kind: typeof BootEventKind.Retry }
  | { readonly kind: typeof BootEventKind.Progress; readonly status: SidecarStatus }
  | { readonly kind: typeof BootEventKind.Connected; readonly connection: Connection }
  | { readonly kind: typeof BootEventKind.Restarting }
  | { readonly kind: typeof BootEventKind.Rebound }
  | { readonly kind: typeof BootEventKind.ConnectFailed; readonly message: string; readonly log: readonly string[] };

export const STARTING_STEP = "Starting";
export const RESTARTING_MESSAGE = "The engine is restarting with an update";

const STEP_TEXT: Readonly<Record<Extract<SidecarStatus, { readonly phase: "starting" }>["step"], string>> = {
  spawn: "Starting the engine",
  listening: "Waiting for the engine to come up (the first launch can take half a minute)",
  health: "Checking that the engine answers",
};

export const initialBoot = (): BootState => ({ phase: BootPhase.Connecting, step: STARTING_STEP });

/** The next state; an event that makes no sense in the state (a progress line after the screen failed, a retry while already connecting) keeps it. */
export function bootStep(state: BootState, event: BootEvent): BootState {
  switch (event.kind) {
    case BootEventKind.Retry:
      return state.phase === BootPhase.Connecting ? state : initialBoot();
    case BootEventKind.Progress: {
      const { status } = event;
      if (status.phase === "failed") {
        if (state.phase === BootPhase.Restarting) {
          return state; // the old engine going away is expected; only a missing new endpoint fails the swap
        }
        // before the engine was ready the rejected connect says the same; after it, this is the only word of the crash
        return state.phase === BootPhase.Failed ? state : { phase: BootPhase.Failed, message: status.reason, log: status.log };
      }
      if (state.phase === BootPhase.Connecting && status.phase === "starting") {
        return { phase: BootPhase.Connecting, step: STEP_TEXT[status.step] };
      }
      return state;
    }
    case BootEventKind.Connected:
      return state.phase === BootPhase.Connecting ? { phase: BootPhase.Ready, connection: event.connection } : state;
    case BootEventKind.ConnectFailed:
      return state.phase === BootPhase.Failed ? state : { phase: BootPhase.Failed, message: event.message, log: event.log };
    case BootEventKind.Restarting:
      return state.phase === BootPhase.Ready ? { phase: BootPhase.Restarting, connection: state.connection, message: RESTARTING_MESSAGE } : state;
    case BootEventKind.Rebound:
      return state.phase === BootPhase.Restarting ? { phase: BootPhase.Ready, connection: state.connection } : state;
    default:
      return assertNever(event, "boot event");
  }
}
