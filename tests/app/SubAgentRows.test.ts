import { describe, expect, test } from "bun:test";

import type { Part, ToolView } from "@agent-harness/app/feed/Reducer";
import { Mark } from "@agent-harness/app/features/subagents/States";
import { GroupKind, RowState, agentLabel, currentTool, delegationsOf, detailLine, finalMessage, formatElapsed, GroupLayout, headerText, INITIAL_BODY_OPEN, BodyPart, layoutOf, MIN_GROUP_SIZE, rowStateOf, singleHeaderText, summarise, timeOfDay, toggledBody, tokenLabel } from "@agent-harness/app/features/subagents/Rows";
import type { Member } from "@agent-harness/app/features/subagents/Rows";

const handle = (job: string, session: string, agent = "general-purpose") => `Started job ${job} for ${agent}. Its session is ${session}. It runs in the background and its result will arrive later in this conversation.`;
const tool = (callId: string, name: string, output: string | null, input: Record<string, unknown> = {}): ToolView => ({ callId, toolUseId: callId, name, input, status: "succeeded", output, isError: false, askId: null, access: null, decidedBy: null, reason: null });
const part = (callId: string): Part => ({ kind: "tool", callId });

describe("delegationsOf", () => {
  test("the delegating calls of a turn, in order, and no other tool", () => {
    const tools = { a: tool("a", "general-purpose", handle("j1", "s1"), { task: "Do A" }), b: tool("b", "lookup", "found 2"), c: tool("c", "researcher", handle("j2", "s2", "researcher")) };
    const parts: Part[] = [part("a"), part("b"), { kind: "text", text: "hi" }, part("c")];
    expect(delegationsOf({ parts, tools })).toEqual([
      { callId: "a", sessionId: "s1", jobId: "j1", agentRef: "general-purpose", task: "Do A" },
      { callId: "c", sessionId: "s2", jobId: "j2", agentRef: "researcher", task: "" },
    ]);
  });

  test("a call still waiting for its output is not one yet", () => {
    expect(delegationsOf({ parts: [part("a")], tools: { a: tool("a", "general-purpose", null) } })).toEqual([]);
  });
});

describe("rowStateOf", () => {
  test.each([
    [Mark.Spinner, RowState.Working],
    [Mark.Clock, RowState.Working],
    [Mark.Shield, RowState.Working],
    [Mark.Check, RowState.Done],
    [Mark.Dot, RowState.Done],
    [Mark.Cross, RowState.Failed],
    [Mark.Ban, RowState.Failed],
  ])("%s reads %s", (mark, state) => {
    expect(rowStateOf(mark)).toBe(state);
  });
});

describe("summarise", () => {
  const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 0, 1, 10, minute, second)).toISOString();
  const member = (state: RowState, startedAt: string | null, endedAt: string | null, tokens: number): Member => ({ state, span: startedAt === null ? null : { startedAt, endedAt }, tokens });
  const now = new Date(at(12, 20));

  test.each([
    { name: "all working: counts, time to now, summed tokens", members: [member("working", at(0), null, 100_000), member("working", at(1), null, 87_400)], expected: { working: 2, done: 0, failed: 0, elapsedMs: 740_000, tokens: 187_400 } },
    { name: "one done: the clock still runs to now", members: [member("done", at(0), at(3), 10), member("working", at(1), null, 5)], expected: { working: 1, done: 1, failed: 0, elapsedMs: 740_000, tokens: 15 } },
    { name: "all ended: the time stops at the last end", members: [member("done", at(0), at(3), 10), member("failed", at(1), at(5, 30), 5)], expected: { working: 0, done: 1, failed: 1, elapsedMs: 330_000, tokens: 15 } },
    { name: "no start known: no time", members: [member("working", null, null, 0)], expected: { working: 1, done: 0, failed: 0, elapsedMs: null, tokens: 0 } },
  ])("$name", ({ members, expected }) => {
    expect(summarise(members, now)).toMatchObject({ total: members.length, ...expected });
  });
});

describe("the words", () => {
  test.each([
    [0, "0s"],
    [45_000, "45s"],
    [555_000, "9m 15s"],
    [3_900_000, "1h 5m"],
  ])("formatElapsed(%d) is %s", (value, text) => expect(formatElapsed(value)).toBe(text));

  test.each([
    [950, "950"],
    [12_000, "12k"],
    [182_900, "182.9k"],
    [187_449, "187.4k"],
    [1_234_567, "1.2M"],
  ])("tokenLabel(%d) is %s", (value, text) => expect(tokenLabel(value)).toBe(text));

  test.each([
    ["general-purpose", "General purpose"],
    ["researcher", "Researcher"],
    ["", "Agent"],
  ])("agentLabel(%p) is %p", (value, text) => expect(agentLabel(value)).toBe(text));

  test("detailLine leaves out what is not known", () => {
    expect(detailLine({ agent: "general-purpose", model: "Sonnet 5.5", tokens: 47_100 })).toBe("General purpose · Sonnet 5.5 · 47.1k tokens");
    expect(detailLine({ agent: "general-purpose", model: null, tokens: 0 })).toBe("General purpose");
  });

  test("timeOfDay is a 12-hour clock, empty when unknown", () => {
    expect(timeOfDay("not a date")).toBe("");
    expect(timeOfDay(null)).toBe("");
    expect(timeOfDay(new Date(2026, 0, 1, 16, 39).toISOString())).toBe("4:39 PM");
  });

  const summary = { total: 3, working: 1, done: 2, failed: 0, elapsedMs: 555_000, tokens: 182_900 };
  test.each([
    [GroupKind.KickedOff, summary, "Started 3 subagents · 1 working · 2 done · 9m 15s · 182.9k tokens"],
    [GroupKind.KickedOff, { total: 1, working: 0, done: 0, failed: 1, elapsedMs: null, tokens: 0 }, "Started 1 subagent · 1 failed"],
    [GroupKind.Reported, summary, "3 subagents reported · 1 working · 2 done · 9m 15s · 182.9k tokens"],
  ])("headerText %s", (kind, value, text) => expect(headerText(kind, value)).toBe(text));
});

describe("layoutOf: one sub-agent or many", () => {
  test("the drawer starts at MIN_GROUP_SIZE", () => expect(MIN_GROUP_SIZE).toBe(2));

  test.each([
    [GroupKind.KickedOff, 0, GroupLayout.None],
    [GroupKind.KickedOff, 1, GroupLayout.Row],
    [GroupKind.KickedOff, 2, GroupLayout.Drawer],
    [GroupKind.KickedOff, 3, GroupLayout.Drawer],
    [GroupKind.Reported, 0, GroupLayout.None],
    [GroupKind.Reported, 1, GroupLayout.Single],
    [GroupKind.Reported, 2, GroupLayout.Drawer],
  ])("%s with %i sub-agents: %s", (kind, count, layout) => expect(layoutOf(kind, count)).toBe(layout));

  test.each([
    { name: "reported", state: RowState.Done, tokens: 6000, task: "Stop all running dev agents", expected: "Agent builder has reported · 7m 35s · 6k tokens · Stop all running dev agents" },
    { name: "still working", state: RowState.Working, tokens: 0, task: "Stop", expected: "Agent builder has been working · 7m 35s · Stop" },
    { name: "failed", state: RowState.Failed, tokens: 0, task: "", expected: "Agent builder has failed · 7m 35s" },
  ])("the merged header of a single reporter, $name", ({ state, tokens, task, expected }) =>
    expect(singleHeaderText({ agentRef: "agent_builder", state, summary: { total: 1, working: 0, done: 1, failed: 0, elapsedMs: 455_000, tokens }, task })).toBe(expected));
});

describe("the Input and Output bubbles of an open report", () => {
  test("the Input starts closed and the Output open", () => expect(INITIAL_BODY_OPEN).toEqual({ input: false, output: true }));

  test.each([
    { part: BodyPart.Input, expected: { input: true, output: true } },
    { part: BodyPart.Output, expected: { input: false, output: false } },
  ])("toggling the $part flips only it", ({ part, expected }) => expect(toggledBody(INITIAL_BODY_OPEN, part)).toEqual(expected));

  test("toggling twice is the start again", () => expect(toggledBody(toggledBody(INITIAL_BODY_OPEN, BodyPart.Input), BodyPart.Input)).toEqual(INITIAL_BODY_OPEN));
});

describe("what a sub-agent shows", () => {
  const turn = (live: boolean, ...parts: Part[]) => ({ live, parts, tools: { x: tool("x", "Bash", null), y: tool("y", "Read", null) } });

  test.each([
    { name: "the latest tool call", turns: [turn(true, part("x"), part("y"))], expected: "Read" },
    { name: "Thinking before any call", turns: [turn(true)], expected: "Thinking" },
    { name: "nothing once it ended", turns: [turn(false, part("x"))], expected: null },
    { name: "nothing before it has a turn", turns: [], expected: null },
  ])("currentTool: $name", ({ turns, expected }) => expect(currentTool(turns)).toBe(expected));

  test("finalMessage is the last text of the last turn", () => {
    expect(finalMessage([turn(false, { kind: "text", text: "first" }, part("x"), { kind: "text", text: "the end" })])).toBe("the end");
    expect(finalMessage([])).toBe("");
  });
});
