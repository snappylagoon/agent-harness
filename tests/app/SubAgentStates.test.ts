import { describe, expect, test } from "bun:test";

import { DelegateState, DelegateStateCause } from "@agent-harness/client-sdk";
import { TURN_STATES } from "@agent-harness/protocol";

import {
  Expand,
  Load,
  Mark,
  bodyOf,
  countLabel,
  isFinished,
  labelOf,
  markOf,
  orderSubAgents,
  partitionArchived,
  rollup,
  stateOf,
  summaryLine,
  taskOf,
  toggled,
  usageLine,
} from "@agent-harness/app/features/subagents/States";
import type { AgentView } from "@agent-harness/app/features/subagents/States";

// The sub-agent menu's state machines (docs/specs/CHAT_COMPOSER_PLAN.md, 4.2): every wire turn state through the shared `delegateState`, the
// words and mark of every state and cause, the roll-up of a group, and the body of a tree node. A value added without a row fails here.

const { Working, Blocked, Done, Idle, Unknown } = DelegateState;
const view = (state: DelegateState, cause: DelegateStateCause | null = null): AgentView => ({ state, cause });
const { Failed, Exhausted, TimedOut, Canceled, NoTurn, Stale } = DelegateStateCause;

describe("the state of a sub-agent", () => {
  // every turn state of the wire has a row: the table is checked against the protocol's list
  const TABLE: Readonly<Record<(typeof TURN_STATES)[number], AgentView>> = {
    pending: view(Working),
    running: view(Working),
    awaiting_approval: view(Blocked),
    awaiting_input: view(Blocked),
    awaiting_tool: view(Working),
    final_answer: view(Done),
    exhausted: view(Unknown, Exhausted),
    failed: view(Unknown, Failed),
    timed_out: view(Unknown, TimedOut),
    canceled: view(Unknown, Canceled),
  };
  const child = (turnState: (typeof TURN_STATES)[number] | null, pendingApprovals = 0) => ({ turnState, pendingApprovals, endedAt: null });

  test("the table covers every turn state of the wire", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...TURN_STATES].sort());
  });

  test.each(TURN_STATES.map((turn) => [turn, TABLE[turn]] as const))("the turn state %s is %j", (turn, expected) => {
    expect(stateOf(child(turn))).toEqual(expected);
  });

  test.each([
    [null, 0, view(Unknown, NoTurn)],
    ["running", 1, view(Blocked)],
  ] as const)("a child at %s with %d approvals pending is %j", (turn, approvals, expected) => {
    expect(stateOf(child(turn, approvals))).toEqual(expected);
  });
});

describe("how a state reads", () => {
  test.each([
    [view(Working), "Working", Mark.Spinner, false],
    [view(Blocked), "Needs you", Mark.Shield, false],
    [view(Done), "Done (unseen)", Mark.Check, true],
    [view(Idle), "Idle", Mark.Dot, true],
    [view(Unknown, Failed), "Failed", Mark.Cross, true],
    [view(Unknown, Exhausted), "Out of steps", Mark.Cross, true],
    [view(Unknown, TimedOut), "Timed out", Mark.Cross, true],
    [view(Unknown, Canceled), "Canceled", Mark.Ban, true],
    [view(Unknown, NoTurn), "No turn", Mark.Clock, false],
    [view(Unknown, Stale), "Stale", Mark.Clock, false],
  ] as const)("%j reads %s, is marked %s (never by colour alone), polling stops: %s", (one, words, mark, finished) => {
    expect(labelOf(one)).toBe(words);
    expect(markOf(one)).toBe(mark);
    expect(isFinished(one)).toBe(finished);
  });
});

describe("the state of a group", () => {
  test.each([
    [[], null],
    [[view(Idle)], view(Idle)],
    [[view(Idle), view(Done)], view(Done)],
    [[view(Done), view(Unknown, Canceled)], view(Unknown, Canceled)],
    [[view(Done), view(Unknown, Failed)], view(Unknown, Failed)],
    [[view(Unknown, Canceled), view(Unknown, Failed)], view(Unknown, Failed)],
    [[view(Unknown, NoTurn)], view(Working)],
    [[view(Done), view(Working), view(Unknown, Failed)], view(Working)],
    [[view(Working), view(Unknown, Failed), view(Blocked)], view(Blocked)],
    [[view(Done), view(Blocked)], view(Blocked)],
  ] as const)("%j shows as %j", (views, shown) => {
    expect(rollup(views)).toEqual(shown);
  });

  test.each([
    [1, "1 sub-agent"],
    [2, "2 sub-agents"],
    [0, "0 sub-agents"],
  ])("%d is written %s", (count, words) => {
    expect(countLabel(count)).toBe(words);
  });

  test("the summary names the states that have members, in the order of the list", () => {
    const counts = { working: 1, blocked: 1, done: 2, idle: 0, unknown: 1 };
    expect(summaryLine(counts)).toBe("1 working, 1 need you, 2 done (unseen), 1 unknown");
  });
});

describe("the order of sub-agents", () => {
  const at = (id: string, createdAt: string) => ({ id, createdAt });

  test("oldest first, ties by id, and the input is left as it was", () => {
    const input = [at("c", "2026-01-02T00:00:00Z"), at("b", "2026-01-01T00:00:00Z"), at("a", "2026-01-01T00:00:00Z")];
    expect(orderSubAgents(input).map((one) => one.id)).toEqual(["a", "b", "c"]);
    expect(input.map((one) => one.id)).toEqual(["c", "b", "a"]);
  });
});

describe("archived sub-agents", () => {
  const child = (id: string, createdAt: string, state: string) => ({ id, createdAt, state }) as Parameters<typeof partitionArchived>[0][number];
  test("a closed one leaves the live list and is listed newest first in the archive", () => {
    const { live, archived } = partitionArchived([child("a", "2026-01-01T00:00:00Z", "active"), child("b", "2026-01-02T00:00:00Z", "closed"), child("c", "2026-01-03T00:00:00Z", "closed"), child("d", "2026-01-04T00:00:00Z", "active")]);
    expect(live.map((one) => one.id)).toEqual(["a", "d"]);
    expect(archived.map((one) => one.id)).toEqual(["c", "b"]);
  });
});

describe("a node of the tree", () => {
  // children, expand, load -> body
  test.each([
    [0, Expand.Collapsed, Load.Idle, "leaf"],
    [0, Expand.Expanded, Load.Loaded, "leaf"],
    [2, Expand.Collapsed, Load.Idle, "collapsed"],
    [2, Expand.Collapsed, Load.Loaded, "collapsed"],
    [2, Expand.Expanded, Load.Idle, "loading"],
    [2, Expand.Expanded, Load.Loading, "loading"],
    [2, Expand.Expanded, Load.Failed, "failed"],
    [2, Expand.Expanded, Load.Loaded, "open"],
  ] as const)("%d children, %s, read %s: %s", (children, expand, load, kind) => {
    expect(bodyOf(children, expand, load).kind).toBe(kind);
  });

  test("a click flips the chevron both ways", () => {
    expect(toggled(Expand.Collapsed)).toBe(Expand.Expanded);
    expect(toggled(Expand.Expanded)).toBe(Expand.Collapsed);
  });
});

describe("what a row says", () => {
  test.each([
    [{ title: "researcher: Survey the sources", agentRef: "researcher" }, "Survey the sources"],
    [{ title: "Sub-agent: delegate it", agentRef: "researcher" }, "Sub-agent: delegate it"],
    [{ title: null, agentRef: "researcher" }, "Untitled task"],
  ])("the task of %j is %s", (child, task) => {
    expect(taskOf(child)).toBe(task);
  });

  test.each([
    [{ turnCount: 1, totalTokens: 0, costUsd: null }, "1 turn"],
    [{ turnCount: 3, totalTokens: 160, costUsd: null }, "3 turns, 160 tokens"],
    [{ turnCount: 1, totalTokens: 160, costUsd: "0.0004" }, "1 turn, 160 tokens, $0.0004"],
  ])("the use %j reads %s", (child, line) => {
    expect(usageLine(child)).toBe(line);
  });
});
