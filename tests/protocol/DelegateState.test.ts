import { describe, expect, test } from "bun:test";

import { DelegateState, DelegateStateCause, STALE_LIMIT_SECONDS, WireTurnState, delegateState } from "@agent-harness/protocol/DelegateState";
import { TURN_STATES } from "@agent-harness/protocol/wire/Views";
import { SESSION_TURN_STATES } from "@agent-harness/sessions/records/index";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const at = (secondsAgo: number): Date => new Date(NOW.getTime() - secondsAgo * 1000);
const base = { pendingApprovals: 0, endedAt: null, viewedAt: null, lastEventAt: at(1), now: NOW } as const;

describe("delegateState", () => {
  test.each([
    { name: "no turn", input: { ...base, turnState: null }, state: DelegateState.Unknown, cause: DelegateStateCause.NoTurn },
    { name: "pending", input: { ...base, turnState: WireTurnState.Pending }, state: DelegateState.Working, cause: null },
    { name: "running", input: { ...base, turnState: WireTurnState.Running }, state: DelegateState.Working, cause: null },
    { name: "awaiting_tool", input: { ...base, turnState: WireTurnState.AwaitingTool }, state: DelegateState.Working, cause: null },
    { name: "awaiting_approval", input: { ...base, turnState: WireTurnState.AwaitingApproval }, state: DelegateState.Blocked, cause: null },
    { name: "awaiting_input", input: { ...base, turnState: WireTurnState.AwaitingInput }, state: DelegateState.Blocked, cause: null },
    { name: "a pending approval beats running", input: { ...base, turnState: WireTurnState.Running, pendingApprovals: 1 }, state: DelegateState.Blocked, cause: null },
    { name: "failed", input: { ...base, turnState: WireTurnState.Failed, endedAt: at(5) }, state: DelegateState.Unknown, cause: DelegateStateCause.Failed },
    { name: "exhausted", input: { ...base, turnState: WireTurnState.Exhausted, endedAt: at(5) }, state: DelegateState.Unknown, cause: DelegateStateCause.Exhausted },
    { name: "timed_out", input: { ...base, turnState: WireTurnState.TimedOut, endedAt: at(5) }, state: DelegateState.Unknown, cause: DelegateStateCause.TimedOut },
    { name: "canceled", input: { ...base, turnState: WireTurnState.Canceled, endedAt: at(5) }, state: DelegateState.Unknown, cause: DelegateStateCause.Canceled },
  ])("$name", ({ input, state, cause }) => {
    expect(delegateState(input)).toEqual({ state, cause });
  });

  test.each([
    { name: "never viewed", viewedAt: null, state: DelegateState.Done },
    { name: "viewed before it ended", viewedAt: at(20), state: DelegateState.Done },
    { name: "viewed at the moment it ended", viewedAt: at(10), state: DelegateState.Idle },
    { name: "viewed after it ended", viewedAt: at(2), state: DelegateState.Idle },
    { name: "as ISO strings", viewedAt: at(2).toISOString(), state: DelegateState.Idle },
  ])("a final answer, $name", ({ viewedAt, state }) => {
    const result = delegateState({ ...base, turnState: WireTurnState.FinalAnswer, endedAt: at(10), viewedAt });
    expect(result).toEqual({ state, cause: null });
  });

  test.each([
    { name: "at the limit", age: STALE_LIMIT_SECONDS, state: DelegateState.Working, cause: null },
    { name: "past the limit", age: STALE_LIMIT_SECONDS + 1, state: DelegateState.Unknown, cause: DelegateStateCause.Stale },
  ])("a running turn whose last event is $name", ({ age, state, cause }) => {
    expect(delegateState({ ...base, turnState: WireTurnState.Running, lastEventAt: at(age) })).toEqual({ state, cause });
  });

  test("the wire's turn states, the constants and the sessions' own list are the same", () => {
    expect(Object.values(WireTurnState)).toEqual([...TURN_STATES]);
    expect([...SESSION_TURN_STATES]).toEqual([...TURN_STATES]);
  });
});
