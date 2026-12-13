import type { AgentRole } from "@agent-harness/core";
import type { SessionAgent } from "../records";

/**
 * `ISessionAgentRepository`: the bindings of sessions to agents (`records/SessionAgent.ts`). At most one `primary` row of a
 * session is active (`endedAt` null): the table's partial unique index holds it, and `add` of a second raises a unique violation.
 */
export interface ISessionAgentRepository {
  /** The session's active row of `role` (the one with no `endedAt`), or null. */
  active(sessionId: string, role: AgentRole): Promise<SessionAgent | null>;

  /** Every row of the session, newest binding first (the active one too). */
  history(sessionId: string): Promise<readonly SessionAgent[]>;

  /** Insert a row; the caller ended the active one in the same unit. */
  add(binding: SessionAgent): Promise<void>;

  /** Set `endedAt` of a row. */
  end(id: string, at: Date): Promise<void>;
}
