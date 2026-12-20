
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
  readonly currentTurn: Pick<SessionTurn, "state"> | null;
  readonly lastTurn: Pick<SessionTurn, "state"> | null;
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
