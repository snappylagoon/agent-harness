/**
 * The state of a session as `agent_session` reports it (docs/specs/2026-12-17-agent-session-plan.md). Derived, never stored.
 *
 * | Condition                                          | State     |
 * |----------------------------------------------------|-----------|
 * | the current turn is not terminal, or the job is not | `working` |
 * | no turn ran yet                                     | `idle`    |
 * | the last turn ended in `final_answer`               | `done`    |
 * | the last turn was canceled                          | `stopped` |
 * | any other ended turn                                | `failed`  |
 */

import { aiJobStateTerminal } from "@agent-harness/agent";
import type { SessionJob, SessionTurn } from "./records";
import { SessionTurnState, sessionTurnStateTerminal } from "./records";

export const AgentSessionState = {
  Working: "working",
  Idle: "idle",
  Done: "done",
  Failed: "failed",
  Stopped: "stopped",
} as const;
export type AgentSessionState = (typeof AgentSessionState)[keyof typeof AgentSessionState];

export type AgentSessionStateInput = {
  /** The turn that is open now, if any. */
  readonly currentTurn: Pick<SessionTurn, "state"> | null;
  /** The turn that ran last on the active timeline, if any. */
  readonly lastTurn: Pick<SessionTurn, "state"> | null;
  /** The job that started the session, if it was started by one. */
  readonly job: Pick<SessionJob, "state"> | null;
};

export function agentSessionStateOf({ currentTurn, lastTurn, job }: AgentSessionStateInput): AgentSessionState {
  if (currentTurn !== null && !sessionTurnStateTerminal(currentTurn.state)) {
    return AgentSessionState.Working;
  }
  if (job !== null && !aiJobStateTerminal(job.state)) {
    return AgentSessionState.Working;
  }
  if (lastTurn === null) {
    return AgentSessionState.Idle;
  }
  if (lastTurn.state === SessionTurnState.FinalAnswer) {
    return AgentSessionState.Done;
  }
  return lastTurn.state === SessionTurnState.Canceled ? AgentSessionState.Stopped : AgentSessionState.Failed;
}
