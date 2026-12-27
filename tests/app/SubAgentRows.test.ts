import { describe, expect, test } from "bun:test";

import { PartStatus } from "@agent-harness/app/feed/Reducer";
import type { Part, ToolView } from "@agent-harness/app/feed/Reducer";
import { Mark } from "@agent-harness/app/features/subagents/States";
import { GroupKind, RowState, SubAgentRowPrefix, agentLabel, agentRowLabel, agentToolLabel, currentTool, assignmentGroupsOf, assignmentsOf, detailLine, formatElapsed, GroupLayout, headerText, layoutOf, MIN_GROUP_SIZE, questionLabel, reportLabel, requestInputOf, subAgentActivity, summaryDetails, rowStateOf, summarise, timeOfDay, tokenLabel } from "@agent-harness/app/features/subagents/Rows";
import type { Member } from "@agent-harness/app/features/subagents/Rows";

const handle = (job: string, session: string, agent = "general-purpose") => `Started job ${job} for ${agent}. Its session is ${session}. It runs in the background and its result will arrive later in this conversation.`;
const tool = (callId: string, name: string, output: string | null, input: Record<string, unknown> = {}): ToolView => ({ callId, toolUseId: callId, name, input, status: "succeeded", output, isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined });
const part = (callId: string): Part => ({ kind: "tool", callId });

describe("an agent_start call", () => {
  test("gives one row for each agent it started, with that agent's task", () => {
    const output = ["one", "two"].map((id) => `Started job j_${id} for agent_${id}. Its session is s_${id}. It runs in the background and its result will arrive later.`).join("\n");
    const call = { callId: "c", name: "agent_start", status: "succeeded", isError: false, output, input: { agents: [{ agent: "one", name: "QA-1", task: "a" }, { agent: "two", task: "b" }] } };
    const view = { parts: [{ kind: "tool", callId: "c" }], tools: { c: call } } as unknown as Parameters<typeof assignmentsOf>[0];
    expect(assignmentsOf(view).map((one) => [one.key, one.sessionId, one.task])).toEqual([["c#0", "s_one", "a"], ["c#1", "s_two", "b"]]);
    expect(assignmentsOf(view).map(one => agentRowLabel(SubAgentRowPrefix.Started, one.agentRef, one.name))).toEqual(["Started QA-1", "Started Two"]);
    expect(assignmentGroupsOf(view).get(0)).toHaveLength(2);
  });
});

describe("assignmentsOf", () => {
  test("the delegating calls of a turn, in order, and no other tool", () => {
    const tools = { a: tool("a", "general-purpose", handle("j1", "s1"), { task: "Do A" }), b: tool("b", "lookup", "found 2"), c: tool("c", "researcher", handle("j2", "s2", "researcher")) };
    const parts: Part[] = [part("a"), part("b"), { kind: "text", text: "hi" }, part("c")];
    expect(assignmentsOf({ parts, tools })).toEqual([
      { callId: "a", key: "a", sessionId: "s1", jobId: "j1", agentRef: "general-purpose", task: "Do A" },
      { callId: "c", key: "c", sessionId: "s2", jobId: "j2", agentRef: "researcher", task: "" },
    ]);
  });

  test("a call still waiting for its output is not one yet", () => {
    expect(assignmentsOf({ parts: [part("a")], tools: { a: tool("a", "general-purpose", null) } })).toEqual([]);
  });
});

describe("agent tool action labels", () => {
  const cases: readonly (readonly [string, ToolView["input"], string | null])[] = [
    ["agent_builder", {}, "Start Builder"],
    ["agent_explorer", { task: "Find the handler" }, "Start Explorer"],
    ["agent_reviewer", { op: "unknown" }, "Start Reviewer"],
    ["agent_message", { to: "s1", text: "Thanks" }, "Send message to Agent"],
    ["agent_ask_parent", {}, "Ask lead agent"],
    ["agent_stop", { to: "s1" }, "Stop agent"],
    ["agent_session", {}, "List running agents"],
    ["agent_session", { targets: ["s1", "s2"], detail: "status" }, "Check status of 2 sessions"],
    ["agent_session", { target: "s1" }, "Read agent messages"],
    ["agent_session", { target: "s1", detail: "status" }, "Check agent status"],
    ["agent_session", { target: "s1", detail: "full" }, "Read agent transcript"],
    ["agent_session", { target: "s1", detail: "status", wait: 15 }, "Check agent status"],
    ["agent_session", { target: "s1", detail: "unknown" }, "Inspect agent session"],
    ["agent_session", { target: "" }, "Inspect agent session"],
    ["agent_start", {}, "Start agents"],
    ["agent_start", { agents: [{ agent: "builder", task: "t" }] }, "Start Builder"],
    ["agent_list", {}, null],
  ];
  test.each(cases)("%s with %p reads %s", (name, input, label) => {
    expect(agentToolLabel({ name, input })).toBe(label);
  });

  test("an agent_stop that names its delegate reads Stop <agent>", () => {
    expect(agentToolLabel({ name: "agent_stop", input: { to: "s1" } }, agentLabel("builder"))).toBe("Stop Builder");
  });
});

test("a message between launches ends the group", () => {
  const tools = {
    a: tool("a", "agent_builder", handle("j1", "s1")),
    b: tool("b", "agent_explorer", handle("j2", "s2")),
    message: tool("message", "agent_message", handle("j3", "s3")),
    c: tool("c", "agent_reviewer", handle("j4", "s4")),
  };
  const groups = assignmentGroupsOf({ parts: [part("a"), part("b"), part("message"), part("c")], tools });
  expect([...groups].map(([index, group]) => [index, group.map((entry) => entry.callId)])).toEqual([[0, ["a", "b"]], [1, []], [3, ["c"]]]);
});

test.each([
  ["reasoning", { kind: "reasoning", text: "weighing it" } as Part, [[0, ["a", "b"]], [2, []]]],
  ["text", { kind: "text", text: "between" } as Part, [[0, ["a"]], [2, ["b"]]]],
  ["a steer", { kind: "user", status: PartStatus.Done, message: { messageId: "u2", text: "between", attachments: [] } } as Part, [[0, ["a"]], [2, ["b"]]]],
  ["a report", { kind: "report", status: PartStatus.Done, results: [] } as Part, [[0, ["a"]], [2, ["b"]]]],
  ["a compaction", { kind: "compaction", node: null, status: PartStatus.Done } as Part, [[0, ["a"]], [2, ["b"]]]],
  ["a skill load", { kind: "skill", status: PartStatus.Done, load: null, checks: [] } as Part, [[0, ["a"]], [2, ["b"]]]],
])("linked launches group across %s only when it is reasoning", (_name, between, expected) => {
  const tools = { a: tool("a", "agent_builder", handle("j1", "s1")), b: tool("b", "agent_explorer", handle("j2", "s2")) };
  const groups = assignmentGroupsOf({ parts: [part("a"), between, part("b")], tools });
  expect([...groups].map(([index, group]) => [index, group.map((entry) => entry.callId)])).toEqual(expected);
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
    { name: "pending admission", members: [member("queued", null, null, 0)], expected: { queued: 1, working: 0, done: 0, failed: 0, elapsedMs: null, tokens: 0 } },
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

  test("group timing and tokens are available as secondary details", () => {
    expect(summaryDetails({ total: 3, working: 1, done: 2, failed: 0, elapsedMs: 555_000, tokens: 182_900 })).toBe("9m 15s \u00b7 182.9k tokens");
    expect(summaryDetails({ total: 1, working: 1, done: 0, failed: 0, elapsedMs: null, tokens: 0 })).toBe("");
  });

  const summary = { total: 3, working: 1, done: 2, failed: 0, elapsedMs: 555_000, tokens: 182_900 };
  test.each([
    [GroupKind.KickedOff, summary, "Started 3 subagents · 1 working · 2 done"],
    [GroupKind.KickedOff, { total: 1, working: 0, done: 0, failed: 1, elapsedMs: null, tokens: 0 }, "Started 1 subagent · 1 failed"],
    [GroupKind.Reported, summary, "3 subagents reported · 1 working · 2 done"],
  ])("headerText %s", (kind, value, text) => expect(headerText(kind, value)).toBe(text));
});

describe("layoutOf: one subagent or many", () => {
  test("the drawer starts at MIN_GROUP_SIZE", () => expect(MIN_GROUP_SIZE).toBe(2));

  test.each([
    [GroupKind.KickedOff, 0, GroupLayout.None],
    [GroupKind.KickedOff, 1, GroupLayout.Row],
    [GroupKind.KickedOff, 2, GroupLayout.Drawer],
    [GroupKind.KickedOff, 3, GroupLayout.Drawer],
    [GroupKind.Reported, 0, GroupLayout.None],
    [GroupKind.Reported, 1, GroupLayout.Single],
    [GroupKind.Reported, 2, GroupLayout.Drawer],
  ])("%s with %i subagents: %s", (kind, count, layout) => expect(layoutOf(kind, count)).toBe(layout));

  test.each([
    ["agent_reviewer", "Message from Reviewer"],
    ["reviewer", "Message from Reviewer"],
    ["general-purpose", "Message from General purpose"],
    ["agent_builder", "Message from Builder"],
    ["", "Message from Agent"],
  ])("the pill of a report, %p: %p", (agentRef, text) => expect(reportLabel(agentRef)).toBe(text));
});

describe("the labels of a subagent's rows", () => {
  test.each([
    ["explorer", "Question from Explorer"],
    ["agent_reviewer", "Question from Reviewer"],
    ["general-purpose", "Question from General purpose"],
    ["", "Question from Agent"],
  ])("a question from %p: %p", (agentRef, text) => expect(questionLabel(agentRef)).toBe(text));

  test.each([
    [SubAgentRowPrefix.Starting, "explorer", "Starting Explorer"],
    [SubAgentRowPrefix.Started, "explorer", "Started Explorer"],
    [SubAgentRowPrefix.Starting, "general-purpose", "Starting General purpose"],
  ])("%s %p: %p", (prefix, agentRef, text) => expect(agentRowLabel(prefix, agentRef)).toBe(text));
});

describe("what a subagent shows", () => {
  const turn = (live: boolean, ...parts: Part[]) => ({ live, parts, tools: { x: tool("x", "Bash", null), y: tool("y", "Read", null) } });

  test.each([
    { name: "the latest tool call", turns: [turn(true, part("x"), part("y"))], expected: "Read" },
    { name: "Thinking before any call", turns: [turn(true)], expected: "Thinking" },
    { name: "nothing once it ended", turns: [turn(false, part("x"))], expected: null },
    { name: "nothing before it has a turn", turns: [], expected: null },
  ])("currentTool: $name", ({ turns, expected }) => expect(currentTool(turns)).toBe(expected));

  test.each([
    { name: "no turn yet: Starting", turns: [], expected: "Starting" },
    { name: "a turn that is not live yet: Starting", turns: [turn(false, part("x"))], expected: "Starting" },
    { name: "a running subagent shows its current tool", turns: [turn(true, part("x"), part("y"))], expected: "Read" },
    { name: "a running subagent with no call yet is thinking", turns: [turn(true)], expected: "Thinking" },
  ])("subAgentActivity: $name", ({ turns, expected }) => expect(subAgentActivity(turns)).toBe(expected));
});

describe("requestInputOf: what a starting tool row shows instead of the tool name", () => {
  test.each([
    { name: "a shell call: its command's first line", tool: "Bash", input: { command: "ls -la\nsecond line" }, expected: "ls -la" },
    { name: "the shell tool spelled in lower case: its command", tool: "bash", input: { command: "git status" }, expected: "git status" },
    { name: "the shell tool spelled in upper case: its command", tool: "BASH", input: { command: "pwd" }, expected: "pwd" },
    { name: "a delegation: its task's first line", tool: "general-purpose", input: { task: "Check the tests\nand report" }, expected: "Check the tests" },
    { name: "a read: its path", tool: "file_read", input: { path: "src/app.ts" }, expected: "src/app.ts" },
    { name: "a search: its query", tool: "web_search", input: { query: "base ui tooltip" }, expected: "base ui tooltip" },
    { name: "other arguments: compact JSON", tool: "lookup", input: { limit: 3, flags: ["a"] }, expected: "{\"limit\":3,\"flags\":[\"a\"]}" },
    { name: "no argument", tool: "ping", input: {}, expected: "" },
    { name: "a blank command falls through to the other arguments", tool: "Bash", input: { command: "  ", path: "a.ts" }, expected: "a.ts" },
    { name: "a lowercase bash call with no command falls through to the other arguments", tool: "bash", input: { task: "Look around" }, expected: "Look around" },
  ])("$name", ({ tool: name, input, expected }) => expect(requestInputOf(name, input)).toBe(expected));
});
