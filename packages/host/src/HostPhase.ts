import { AiErrorCode } from "@agent-harness/core";


export type HostPhase = "created" | "starting" | "started" | "disposing" | "disposed";

export type HostEvent = "start" | "started" | "start_failed" | "dispose" | "drained";

export type HostDoor = "start" | "detach" | "subscribe" | "work";

function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}

export class HostDisposedError extends Error {
  readonly code = AiErrorCode.HostDisposed;

  constructor(door: HostDoor) {
    super(`the host is disposed: ${door} is refused`);
    this.name = "HostDisposedError";
  }
}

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
