
import type { AiAgentResponse } from "@agent-harness/agent/Authoring";
import type { SessionAgent, SessionConfig, SessionRuntime, SessionTurn } from "../records";

export const TURN_LOST = "turn_lost";

export const CONNECTION_LOST =
  "the session-service lost its database connection while it held this turn: nothing of it was kept; ask again";

export const DATABASE_BUSY =
  "the database was busy for too long while this turn ran: nothing of it was kept; the turn can be asked again";

export const INLINE = "inline";

export type TurnResult = {
  readonly kind: "turn_result";
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  readonly nextTurn: SessionTurn | null;
};

export function isTurnResult(item: unknown): item is TurnResult {
  return typeof item === "object" && item !== null && (item as { kind?: unknown }).kind === "turn_result";
}

export type RunSettings = {
  readonly config: SessionConfig;
  readonly runtime: SessionRuntime | null;
  readonly typeSettingsVersion: number | null;
  readonly sessionSettingsVersion: number | null;
  readonly binding?: SessionAgent | null;
};
