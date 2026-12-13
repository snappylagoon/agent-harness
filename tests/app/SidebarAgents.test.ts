import { describe, expect, test } from "bun:test";

import { DelegateState, DelegateStateCause } from "@agent-harness/client-sdk";
import { FILTER_STATES, TASK_CHARS, allStates, countStates, filterAgents, hiddenCount, rowView, sortAgents, taskLine, toggleState } from "@agent-harness/app/features/sidebar/Agents";
import type { DelegateItem } from "@agent-harness/app/features/sidebar/Agents";

// The sidebar's Agents pane as data: the order of the rows and the words of one row.

const item = (over: Partial<DelegateItem>): DelegateItem =>
  ({ id: "s1", agentRef: "writer", task: "Draft it", parentTitle: "Lead", agentState: DelegateState.Idle, agentStateCause: null, updatedAt: "2026-01-01T00:00:00.000Z", ...over }) as DelegateItem;

describe("sidebar agents", () => {
  test("rows sort blocked, working, done, idle, unknown, then newest first", () => {
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
    const rows = [
      item({ id: "u", agentState: DelegateState.Unknown, updatedAt: at(9) }),
      item({ id: "i", agentState: DelegateState.Idle, updatedAt: at(9) }),
      item({ id: "d", agentState: DelegateState.Done, updatedAt: at(9) }),
      item({ id: "w-old", agentState: DelegateState.Working, updatedAt: at(1) }),
      item({ id: "w-new", agentState: DelegateState.Working, updatedAt: at(2) }),
      item({ id: "b", agentState: DelegateState.Blocked, updatedAt: at(1) }),
    ];
    expect(sortAgents(rows).map((row) => row.id)).toEqual(["b", "w-new", "w-old", "d", "i", "u"]);
  });

  test.each([
    { task: "one\ntwo", line: "one" },
    { task: "\n\n  second line  \nthird", line: "second line" },
    { task: "", line: "" },
    { task: "x".repeat(TASK_CHARS + 20), line: `${"x".repeat(TASK_CHARS - 1)}…` },
  ])("the task line of %j", ({ task, line }) => {
    expect(taskLine(task)).toBe(line);
  });

  test.each([
    { over: { agentState: DelegateState.Blocked }, label: "Needs you", mark: "shield" },
    { over: { agentState: DelegateState.Working }, label: "Working", mark: "spinner" },
    { over: { agentState: DelegateState.Done }, label: "Done (unseen)", mark: "check" },
    { over: { agentState: DelegateState.Unknown, agentStateCause: DelegateStateCause.Failed }, label: "Failed", mark: "cross" },
  ])("a row in state $over.agentState reads $label", ({ over, label, mark }) => {
    const row = rowView(item(over));
    expect([row.name, row.task, row.chat, row.issue, row.label, row.mark]).toEqual(["writer", "Draft it", "Lead", null, label, mark]);
  });

  test("a chat with no title and an issue number show as such", () => {
    const row = rowView(item({ parentTitle: null, issue: 7 }));
    expect([row.chat, row.issue]).toEqual(["Untitled chat", 7]);
  });
});

describe("sidebar agents state filter", () => {
  const views = [DelegateState.Working, DelegateState.Working, DelegateState.Blocked, DelegateState.Idle].map((agentState, index) => rowView(item({ id: `s${index}`, agentState })));

  test("by default every state is shown and none is hidden", () => {
    expect([allStates().size, hiddenCount(allStates()), filterAgents(views, allStates()).length]).toEqual([FILTER_STATES.length, 0, views.length]);
  });

  test.each<{ hide: DelegateState[]; ids: string[]; hidden: number }>([
    { hide: [DelegateState.Working], ids: ["s2", "s3"], hidden: 1 },
    { hide: [DelegateState.Working, DelegateState.Idle], ids: ["s2"], hidden: 2 },
    { hide: [DelegateState.Done], ids: ["s0", "s1", "s2", "s3"], hidden: 1 },
    { hide: [...FILTER_STATES], ids: [], hidden: FILTER_STATES.length },
  ])("hiding $hide leaves $ids", ({ hide, ids, hidden }) => {
    const shown = hide.reduce((set, state) => toggleState(set, state, false), allStates());
    expect([filterAgents(views, shown).map((row) => row.id), hiddenCount(shown)]).toEqual([[...ids], hidden]);
  });

  test("the counts are per state, and turning a state back on restores it", () => {
    expect(countStates(views)).toEqual({ working: 2, blocked: 1, done: 0, idle: 1, unknown: 0 });
    const off = toggleState(allStates(), DelegateState.Idle, false);
    expect(toggleState(off, DelegateState.Idle, true)).toEqual(allStates());
    expect(off.has(DelegateState.Idle)).toBe(false);
  });

});
