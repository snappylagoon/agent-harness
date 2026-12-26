import { describe, expect, test } from "bun:test";

import { AssignmentState, AssignmentStateCause, STALE_LIMIT_SECONDS, WireTurnState, assignmentState } from "@agent-harness/protocol/AssignmentState";
import { TURN_STATES } from "@agent-harness/protocol/wire/Views";
import { SESSION_TURN_STATES } from "@agent-harness/sessions/records/index";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const at = (secondsAgo: number): Date => new Date(NOW.getTime() - secondsAgo * 1000);
const base = { pendingApprovals: 0, endedAt: null, viewedAt: null, lastEventAt: at(1), now: NOW } as const;

describe("assignmentState", () => {
  test.each([
    { name: "no turn", input: { ...base, turnState: null }, state: AssignmentState.Unknown, cause: AssignmentStateCause.NoTurn },
    { name: "pending", input: { ...base, turnState: WireTurnState.Pending }, state: AssignmentState.Working, cause: null },
    { name: "running", input: { ...base, turnState: WireTurnState.Running }, state: AssignmentState.Working, cause: null },
    { name: "awaiting_tool", input: { ...base, turnState: WireTurnState.AwaitingTool }, state: AssignmentState.Working, cause: null },
    { name: "awaiting_approval", input: { ...base, turnState: WireTurnState.AwaitingApproval }, state: AssignmentState.Blocked, cause: null },
    { name: "awaiting_input", input: { ...base, turnState: WireTurnState.AwaitingInput }, state: AssignmentState.Blocked, cause: null },
    { name: "a pending approval beats running", input: { ...base, turnState: WireTurnState.Running, pendingApprovals: 1 }, state: AssignmentState.Blocked, cause: null },
    { name: "failed", input: { ...base, turnState: WireTurnState.Failed, endedAt: at(5) }, state: AssignmentState.Unknown, cause: AssignmentStateCause.Failed },
    { name: "exhausted", input: { ...base, turnState: WireTurnState.Exhausted, endedAt: at(5) }, state: AssignmentState.Unknown, cause: AssignmentStateCause.Exhausted },
    { name: "timed_out", input: { ...base, turnState: WireTurnState.TimedOut, endedAt: at(5) }, state: AssignmentState.Unknown, cause: AssignmentStateCause.TimedOut },
    { name: "canceled", input: { ...base, turnState: WireTurnState.Canceled, endedAt: at(5) }, state: AssignmentState.Unknown, cause: AssignmentStateCause.Canceled },
  ])("$name", ({ input, state, cause }) => {
    expect(assignmentState(input)).toEqual({ state, cause });
  });

  test.each([
    { name: "never viewed", viewedAt: null, state: AssignmentState.Done },
    { name: "viewed before it ended", viewedAt: at(20), state: AssignmentState.Done },
    { name: "viewed at the moment it ended", viewedAt: at(10), state: AssignmentState.Idle },
    { name: "viewed after it ended", viewedAt: at(2), state: AssignmentState.Idle },
    { name: "as ISO strings", viewedAt: at(2).toISOString(), state: AssignmentState.Idle },
  ])("a final answer, $name", ({ viewedAt, state }) => {
    const result = assignmentState({ ...base, turnState: WireTurnState.FinalAnswer, endedAt: at(10), viewedAt });
    expect(result).toEqual({ state, cause: null });
  });

  test.each([
    { name: "at the limit", age: STALE_LIMIT_SECONDS, state: AssignmentState.Working, cause: null },
    { name: "past the limit", age: STALE_LIMIT_SECONDS + 1, state: AssignmentState.Unknown, cause: AssignmentStateCause.Stale },
  ])("a running turn whose last event is $name", ({ age, state, cause }) => {
    expect(assignmentState({ ...base, turnState: WireTurnState.Running, lastEventAt: at(age) })).toEqual({ state, cause });
  });

  test("the wire's turn states, the constants and the sessions' own list are the same", () => {
    expect(Object.values(WireTurnState)).toEqual([...TURN_STATES]);
    expect([...SESSION_TURN_STATES]).toEqual([...TURN_STATES]);
  });
});

test("legacy state exports are aliases of the canonical work state", async () => {
  const legacy = await import("@agent-harness/protocol/DelegateState");
  expect(legacy.DelegateState).toBe(AssignmentState);
  expect(legacy.DelegateStateCause).toBe(AssignmentStateCause);
  expect(legacy.delegateState).toBe(assignmentState);
});
