import type { AgentError } from "./AgentError";

// The life of one subscription `Run` as a state machine. `runStep` is the only place a phase changes; it is pure, so the whole
// table (every phase x every event) is tested without a socket.
//
// A connection "proves useful" when it delivered an event or stayed subscribed for `STABLE_MS`. Only a useful connection resets the
// attempt counter, so a server that accepts the subscribe and then drops every socket still reaches `maxAttempts` and fails the
// stream with the retry-limit error.

/** How long a subscribed connection must stay up before it counts as useful when it delivered no event (an idle feed). */
export const STABLE_MS = 5_000;

/** Why a run ended. */
export type RunEnd =
  | { readonly kind: "done" }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly error: AgentError };

export type RunPhase =
  | { readonly kind: "connecting"; readonly attempt: number }
  | { readonly kind: "subscribed"; readonly attempt: number }
  | { readonly kind: "backoff"; readonly attempt: number }
  | { readonly kind: "ended"; readonly reason: RunEnd };

/** How a connection ended, as the loop sees it. */
export type RunOutcome =
  | { readonly kind: "ended" }
  | { readonly kind: "stopped" }
  | { readonly kind: "lagged" }
  | { readonly kind: "drop"; readonly error: AgentError }
  | { readonly kind: "fail"; readonly error: AgentError };

export type RunEvent =
  | { readonly kind: "subscribed" }
  | { readonly kind: "outcome"; readonly outcome: RunOutcome; readonly useful: boolean }
  | { readonly kind: "slept" }
  | { readonly kind: "stop" };

export type RunConfig = { readonly maxAttempts: number; readonly retryable: (error: AgentError) => boolean };

/** The compiler proves a switch covers every case; this is the runtime half. (Local copy: the SDK cannot import core.) */
function assertNever(value: never, what = "value"): never {
  throw new Error(`Unhandled ${what}: ${JSON.stringify(value)}`);
}

export const RUN_START: RunPhase = { kind: "connecting", attempt: 0 };

const ended = (reason: RunEnd): RunPhase => ({ kind: "ended", reason });

/** An event that does not apply to the phase leaves it as it is. */
export function runStep(phase: RunPhase, event: RunEvent, config: RunConfig): RunPhase {
  switch (phase.kind) {
    case "ended":
      return phase;
    case "connecting":
    case "subscribed":
      return fromLive(phase, event, config);
    case "backoff":
      switch (event.kind) {
        case "slept":
          return { kind: "connecting", attempt: phase.attempt };
        case "stop":
          return ended({ kind: "stopped" });
        case "subscribed":
        case "outcome":
          return phase;
        default:
          return assertNever(event, "run event");
      }
    default:
      return assertNever(phase, "run phase");
  }
}

function fromLive(phase: Extract<RunPhase, { kind: "connecting" | "subscribed" }>, event: RunEvent, config: RunConfig): RunPhase {
  switch (event.kind) {
    case "subscribed":
      return { kind: "subscribed", attempt: phase.attempt };
    case "slept":
      return phase;
    case "stop":
      return ended({ kind: "stopped" });
    case "outcome": {
      const outcome = event.outcome;
      const attempt = event.useful ? 0 : phase.attempt;
      switch (outcome.kind) {
        case "ended":
          return ended({ kind: "done" });
        case "stopped":
          return ended({ kind: "stopped" });
        case "fail":
          return ended({ kind: "failed", error: outcome.error });
        case "lagged":
          return { kind: "connecting", attempt };
        case "drop":
          return !config.retryable(outcome.error) || attempt + 1 > config.maxAttempts
            ? ended({ kind: "failed", error: outcome.error })
            : { kind: "backoff", attempt: attempt + 1 };
        default:
          return assertNever(outcome, "run outcome");
      }
    }
    default:
      return assertNever(event, "run event");
  }
}
