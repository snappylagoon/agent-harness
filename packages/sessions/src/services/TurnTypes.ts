/** What a turn that ended is handed as, and the codes and markers every part of the turn runner shares (`TurnRunner.ts` re-exports them). */

import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { SessionAgent, SessionConfig, SessionRuntime, SessionTurn } from "../records";

/** The code a turn that cannot go on ends with (the runtime client's too, `runtime.client`). */
export const TURN_LOST = "turn_lost";

export const CONNECTION_LOST =
  "the session-service lost its database connection while it held this turn: nothing of it was kept; ask again";

/** `claimedBy` of a turn that was started and executed in one call. */
export const INLINE = "inline";

/** What a turn that ended is handed to its caller as (the last item of `executeClaimed`). */
export type TurnResult = {
  readonly kind: "turn_result";
  /** Closed: its state, tokens, steps and cost are from the run's response. */
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  /** The `pending` turn the queue made when this one ended: run it, or leave it to a worker. */
  readonly nextTurn: SessionTurn | null;
};

export function isTurnResult(item: unknown): item is TurnResult {
  return typeof item === "object" && item !== null && (item as { kind?: unknown }).kind === "turn_result";
}

/** What a turn runs with, read from the type's layer and the session's own over it: the effective settings, the type's runtime and its version. */
export type RunSettings = {
  readonly config: SessionConfig;
  readonly runtime: SessionRuntime | null;
  readonly typeSettingsVersion: number | null;
  /** The version of the session's own layer it ran with, null when the session overrode nothing. */
  readonly sessionSettingsVersion: number | null;
  /** The session's active primary binding to an agent (the agent layer of the ladder comes from it), null when it runs as the host's one agent. */
  readonly binding?: SessionAgent | null;
};
