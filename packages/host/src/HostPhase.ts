import { AiErrorCode } from "@agent-harness/core";

// The host's lifecycle as a union with one transition function (`hostStep`) and one rule for what each phase accepts (`hostAllows`).
//
//   created --start--> starting --started--> started
//   any live phase --dispose--> disposing --drained--> disposed
//
// Disposing is the drain: the loops are stopped and the turns running without a caller are let finish, so work that is already in
// flight (a turn's own `withEnv` calls) still runs. Disposed is the store closing and closed: every door refuses. Doors that
// START something (`start`, `detach`, `onChange`) already refuse in Disposing.

export type HostPhase = "created" | "starting" | "started" | "disposing" | "disposed";

export type HostEvent = "start" | "started" | "start_failed" | "dispose" | "drained";

/** A door of the host: `start` begins the loops, `detach` and `subscribe` begin something, `work` is any use of the store. */
export type HostDoor = "start" | "detach" | "subscribe" | "work";

/** The compiler proves a switch covers every case; this is the runtime half. */
function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}

/** Raised by a door that the phase refuses: `code` is `host_disposed` (docs/PROTOCOL.md, error table). */
export class HostDisposedError extends Error {
  readonly code = AiErrorCode.HostDisposed;

  constructor(door: HostDoor) {
    super(`the host is disposed: ${door} is refused`);
    this.name = "HostDisposedError";
  }
}

/** An event that does not apply to the phase leaves it as it is. */
export function hostStep(phase: HostPhase, event: HostEvent): HostPhase {
  switch (phase) {
    case "created":
      switch (event) {
        case "start":
          return "starting";
        case "dispose":
          return "disposing";
        case "started":
        case "start_failed":
        case "drained":
          return phase;
        default:
          return assertNever(event, "host event");
      }
    case "starting":
      switch (event) {
        case "started":
          return "started";
        case "start_failed":
          return "created";
        case "dispose":
          return "disposing";
        case "start":
        case "drained":
          return phase;
        default:
          return assertNever(event, "host event");
      }
    case "started":
      switch (event) {
        case "dispose":
          return "disposing";
        case "start":
        case "started":
        case "start_failed":
        case "drained":
          return phase;
        default:
          return assertNever(event, "host event");
      }
    case "disposing":
      return event === "drained" ? "disposed" : phase;
    case "disposed":
      return phase;
    default:
      return assertNever(phase, "host phase");
  }
}

/** Whether a door is open in a phase. */
export function hostAllows(phase: HostPhase, door: HostDoor): boolean {
  switch (phase) {
    case "created":
    case "starting":
    case "started":
      return true;
    case "disposing":
      return door === "work";
    case "disposed":
      return false;
    default:
      return assertNever(phase, "host phase");
  }
}
