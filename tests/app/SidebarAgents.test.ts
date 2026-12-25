import { describe, expect, test } from "bun:test";

import { DelegateState, DelegateStateCause } from "@agent-harness/client-sdk";
import { AttentionState } from "@agent-harness/app/features/attention/Attention";
import { SessionActivity } from "@agent-harness/protocol";
import { STRIP_CAP, TASK_CHARS, rowView, sortAgents, stripDot, stripOf, taskLine } from "@agent-harness/app/features/sidebar/Agents";
import type { DelegateItem } from "@agent-harness/app/features/sidebar/Agents";


const item = (over: Partial<DelegateItem>): DelegateItem =>
  ({ id: "s1", agentRef: "writer", task: "Draft it", parentTitle: "Lead", agentState: DelegateState.Idle, agentStateCause: null, labels: {}, updatedAt: "2026-01-01T00:00:00.000Z", ...over }) as DelegateItem;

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

  test.each([
    { state: DelegateState.Blocked, activity: undefined, dot: AttentionState.NeedsYou },
    { state: DelegateState.Blocked, activity: SessionActivity.Background, dot: AttentionState.NeedsYou },
    { state: DelegateState.Working, activity: SessionActivity.Turn, dot: null },
    { state: DelegateState.Done, activity: undefined, dot: AttentionState.DoneUnseen },
    { state: DelegateState.Done, activity: SessionActivity.Background, dot: null },
    { state: DelegateState.Idle, activity: undefined, dot: null },
    { state: DelegateState.Unknown, activity: undefined, dot: null },
  ])("the strip dot of $state with activity $activity is $dot", ({ state, activity, dot }) => {
    expect(stripDot({ state, cause: null }, activity)).toBe(dot);
  });

  test.each([
    { count: 0, shown: 0, more: 0 },
    { count: STRIP_CAP, shown: STRIP_CAP, more: 0 },
    { count: STRIP_CAP + 3, shown: STRIP_CAP, more: 3 },
  ])("the strip of $count agents shows $shown and +$more", ({ count, shown, more }) => {
    const out = stripOf(Array.from({ length: count }, (_, index) => index));
    expect([out.shown.length, out.more]).toEqual([shown, more]);
  });
});
