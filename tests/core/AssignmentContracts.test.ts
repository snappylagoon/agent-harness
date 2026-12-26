import { expect, test } from "bun:test";
import {
  AGENT_TALK_TOOL_NAMES, AgentRole, AiErrorCode, AssignmentReviewMode, CATALOG_AGENT_PREFIX,
  DEFAULT_ASSIGNMENT_REVIEW, DelegateState, DelegateStateCause, SubagentState, SubagentStateCause,
  agentRoleOf, assignableAgentsOf, delegateState, subagentErrorCodeOf, subagentState,
} from "@agent-harness/core";
import { CATALOG_DELEGATE_PREFIX, DELEGATE_TALK_TOOL_NAMES } from "@agent-harness/core/DelegateTalk";
import { DEFAULT_DELEGATION_REVIEW, DelegationReviewMode } from "@agent-harness/core/DelegationReview";

test.each([
  ["catalog prefix", CATALOG_AGENT_PREFIX, CATALOG_DELEGATE_PREFIX],
  ["talk tools", AGENT_TALK_TOOL_NAMES, DELEGATE_TALK_TOOL_NAMES],
  ["review modes", AssignmentReviewMode, DelegationReviewMode],
  ["default review", DEFAULT_ASSIGNMENT_REVIEW, DEFAULT_DELEGATION_REVIEW],
  ["session states", SubagentState, DelegateState],
  ["state causes", SubagentStateCause, DelegateStateCause],
  ["state reducer", subagentState, delegateState],
])("%s has the same canonical and legacy export", (_name, current, legacy) => {
  expect(current).toBe(legacy);
});

test("agent tool wire names retain their spelling", () => {
  expect(CATALOG_AGENT_PREFIX).toBe("agent_");
  expect(AGENT_TALK_TOOL_NAMES).toEqual(["agent_message", "agent_session", "agent_ask_parent", "agent_stop"]);
});

test("assignment review retains the stored mode values", () => {
  expect(AssignmentReviewMode).toEqual({ Off: "off", Reviewer: "reviewer" });
});

test.each([
  [{}, []],
  [{ delegates: ["builder"] }, ["builder"]],
  [{ assignableAgents: ["reviewer"] }, ["reviewer"]],
  [{ assignableAgents: [], delegates: ["builder"] }, []],
])("assignableAgentsOf reads a raw historical or current snapshot %j", (definition, expected) => {
  expect(assignableAgentsOf(definition)).toEqual(expected);
});

test.each([
  [AgentRole.Primary, AgentRole.Primary],
  [AgentRole.Subagent, AgentRole.Subagent],
  [AgentRole.Delegate, AgentRole.Subagent],
  [null, null],
  ["unknown", null],
])("agentRoleOf(%j) reads current and legacy roles", (input, expected) => {
  const role = agentRoleOf(input);
  expect(role).toBe(expected);
  expect(agentRoleOf(role)).toBe(role);
});

test("the canonical child role has the agreed wire spelling", () => {
  expect(AgentRole.Subagent).toBe("subagent");
  expect(AgentRole.Delegate).toBe("delegate");
});

test.each([
  [AiErrorCode.DelegateNotYours, AiErrorCode.SubagentNotYours],
  [AiErrorCode.DelegateNotFound, AiErrorCode.SubagentNotFound],
  [AiErrorCode.DelegateStoppedByPerson, AiErrorCode.SubagentStoppedByPerson],
  [AiErrorCode.NotADelegate, AiErrorCode.NotASubagent],
  [AiErrorCode.DelegateCapReached, AiErrorCode.SubagentCapReached],
  [AiErrorCode.DelegateTreeFull, AiErrorCode.SubagentTreeFull],
  [AiErrorCode.TimedOut, AiErrorCode.TimedOut],
  ["external_error", "external_error"],
])("subagent errors normalize %s without rewriting other failures", (legacy, current) => {
  expect(subagentErrorCodeOf(legacy)).toBe(current);
  expect(subagentErrorCodeOf(current)).toBe(current);
});
