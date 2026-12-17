import { describe, expect, test } from "bun:test";

import { AiJobState } from "@agent-harness/agent";
import { AgentSessionState, agentSessionStateOf } from "@agent-harness/sessions/AgentSessionState";
import { SessionTurnState } from "@agent-harness/sessions/records";

const turn = (state: SessionTurnState) => ({ state });
const job = (state: AiJobState) => ({ state });

describe("agentSessionStateOf derives the state", () => {
  test.each([
    ["a running current turn", turn(SessionTurnState.Running), null, null, AgentSessionState.Working],
    ["a pending current turn", turn(SessionTurnState.Pending), null, null, AgentSessionState.Working],
    ["a turn waiting for approval", turn(SessionTurnState.AwaitingApproval), turn(SessionTurnState.FinalAnswer), null, AgentSessionState.Working],
    ["a running job after an ended turn", null, turn(SessionTurnState.FinalAnswer), job(AiJobState.Running), AgentSessionState.Working],
    ["no turn and no job", null, null, null, AgentSessionState.Idle],
    ["no turn, a finished job", null, null, job(AiJobState.Succeeded), AgentSessionState.Idle],
    ["a final answer", null, turn(SessionTurnState.FinalAnswer), null, AgentSessionState.Done],
    ["a final answer, job succeeded", turn(SessionTurnState.FinalAnswer), turn(SessionTurnState.FinalAnswer), job(AiJobState.Succeeded), AgentSessionState.Done],
    ["a canceled turn", null, turn(SessionTurnState.Canceled), null, AgentSessionState.Stopped],
    ["a canceled turn, job canceled", null, turn(SessionTurnState.Canceled), job(AiJobState.Canceled), AgentSessionState.Stopped],
    ["a failed turn", null, turn(SessionTurnState.Failed), null, AgentSessionState.Failed],
    ["an exhausted turn", null, turn(SessionTurnState.Exhausted), job(AiJobState.Failed), AgentSessionState.Failed],
  ])("%s", (_name, currentTurn, lastTurn, theJob, expected) => {
    expect(agentSessionStateOf({ currentTurn, lastTurn, job: theJob })).toBe(expected);
  });
});
