import { describe, expect, test } from "bun:test";

import { PartStatus, emptyLiveTurn, inlineParts, partStatus, reduceFeed, reportStatus, skillStatus } from "@agent-harness/app/feed/Reducer";
import type { DelegateResult, Part, ToolStatus, ToolView } from "@agent-harness/app/feed/Reducer";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

const tool = (status: ToolStatus): ToolView => ({ callId: "c", toolUseId: "u", name: "bash", input: {}, status, output: null, isError: false, askId: null, access: null, decidedBy: null, reason: null });
const result = (status: DelegateResult["status"]) => ({ jobId: "j", callId: null, status, sessionId: null, issue: null, summary: "", text: "" }) as DelegateResult;
const NONE = { skills: [], unresolved: [], tools: [] };

describe("the status of each kind of event part", () => {
  test.each([
    ["a tool call not started", { kind: "tool", callId: "c" }, { c: tool("pending") }, PartStatus.Running],
    ["a running tool call", { kind: "tool", callId: "c" }, { c: tool("running") }, PartStatus.Running],
    ["a tool call waiting for approval", { kind: "tool", callId: "c" }, { c: tool("awaiting_approval") }, PartStatus.Waiting],
    ["a tool call that succeeded", { kind: "tool", callId: "c" }, { c: tool("succeeded") }, PartStatus.Done],
    ["a tool call that failed", { kind: "tool", callId: "c" }, { c: tool("failed") }, PartStatus.Failed],
    ["a tool call that was denied", { kind: "tool", callId: "c" }, { c: tool("denied") }, PartStatus.Failed],
    ["a tool call with no view yet", { kind: "tool", callId: "x" }, {}, PartStatus.Running],
    ["a steer message", { kind: "user", status: PartStatus.Done, message: { messageId: null, text: "x", attachments: [] } }, {}, PartStatus.Done],
    ["a report that worked", { kind: "report", status: PartStatus.Done, results: [] }, {}, PartStatus.Done],
    ["a report that did not", { kind: "report", status: PartStatus.Failed, results: [] }, {}, PartStatus.Failed],
    ["a skill load", { kind: "skill", status: PartStatus.Done, load: null, checks: [] }, {}, PartStatus.Done],
    ["a compaction that runs", { kind: "compaction", node: null, status: PartStatus.Running }, {}, PartStatus.Running],
    ["a compaction that is done", { kind: "compaction", node: null, status: PartStatus.Done, separator: null }, {}, PartStatus.Done],
    ["a compaction that failed", { kind: "compaction", node: null, status: PartStatus.Failed, error: null }, {}, PartStatus.Failed],
    ["text, which is no event", { kind: "text", text: "x" }, {}, null],
    ["reasoning, which is no event", { kind: "reasoning", text: "x" }, {}, null],
  ] as const)("%s", (_name, part, tools, expected) => {
    expect(partStatus(part as unknown as Part, tools)).toBe(expected);
  });

  test.each([
    ["no result", [], PartStatus.Done],
    ["every result done", [result("done"), result("done")], PartStatus.Done],
    ...(["failed", "stopped", "budget", "lost"] as const).map((status) => [`one result ${status}`, [result("done"), result(status)], PartStatus.Failed] as const),
  ] as const)("a report with %s", (_name, results, expected) => {
    expect(reportStatus(results)).toBe(expected);
  });

  test.each([
    ["one skill loaded", { skills: [{ name: "a", size: 1 }], unresolved: [], tools: [] }, [], PartStatus.Done],
    ["a skill loaded, another name unresolved", { skills: [{ name: "a", size: 1 }], unresolved: ["b"], tools: [] }, [], PartStatus.Done],
    ["only unresolved names", { ...NONE, unresolved: ["b"] }, [], PartStatus.Failed],
    ["a check that loaded a tool", null, [{ skill: "a", loaded: ["t"], unavailable: [] }], PartStatus.Done],
    ["a check where every tool was unavailable", null, [{ skill: "a", loaded: [], unavailable: [{ name: "t", why: "missing" as const }] }], PartStatus.Failed],
  ])("a skill load with %s", (_name, load, checks, expected) => {
    expect(skillStatus(load, checks)).toBe(expected);
  });
});

describe("a status is on the part wherever the part is made", () => {
  test("a message of the turn that holds sub-agent results gives a done user part and a report part", () => {
    const parts = inlineParts({ messageId: "m", text: "steer", attachments: [] }, [result("done"), result("lost")]);
    expect(parts.map((part) => [part.kind, partStatus(part, {})])).toEqual([["user", PartStatus.Done], ["report", PartStatus.Failed]]);
  });

  test("a skill load through the feed, then a check that adds nothing loaded, keeps the status in step with its data", () => {
    let state = emptyLiveTurn();
    state = reduceFeed(state, { e: { seq: 1, kind: "skill.loaded", skills: [], unresolved: ["gone"], tools: [] } });
    expect(state.parts).toMatchObject([{ kind: "skill", status: PartStatus.Failed }]);
    state = reduceFeed(state, { e: { seq: 2, kind: "skill.tools_checked", skill: "a", loaded: ["t"], unavailable: [] } });
    expect(state.parts).toMatchObject([{ kind: "skill", status: PartStatus.Done }]);
  });

  test("a stored turn gives the steer, the report and the tool calls their statuses", () => {
    const text = (role: string, value: string) => ({ role, content: [{ kind: "text", text: value }] });
    const delegate = '<delegate_result job="j1" call="c1" status="failed" session="s9">\nfailed\nthe delegate stopped\n</delegate_result>';
    const view = viewOfTranscript({
      turn: { id: "t1", state: "final_answer", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" },
      messages: [
        { id: "m0", sequence: 0, createdAt: "2026-01-01T00:00:00Z", message: text("user", "go") },
        { id: "m1", sequence: 1, createdAt: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ kind: "tool_use", toolUseId: "u1", name: "bash", input: {} }] } },
        { id: "m2", sequence: 2, createdAt: "2026-01-01T00:00:02Z", message: { role: "tool", content: [{ kind: "tool_result", toolUseId: "u1", output: "ok", isError: false }] } },
        { id: "m3", sequence: 3, createdAt: "2026-01-01T00:00:03Z", message: text("user", "also this") },
        { id: "m4", sequence: 4, createdAt: "2026-01-01T00:00:04Z", message: text("user", delegate) },
        { id: "m5", sequence: 5, createdAt: "2026-01-01T00:00:05Z", message: text("assistant", "done") },
      ],
      toolCalls: [{ turnId: "t1", callId: "c-u1", toolUseId: "u1", state: "succeeded", call: { name: "bash", input: {}, state: "succeeded", result: { kind: "tool_result", toolUseId: "u1", output: "ok", isError: false }, error: null } }],
      separators: [],
    } as unknown as TranscriptTurn);
    expect(view.parts.map((part) => [part.kind, partStatus(part, view.tools)])).toEqual([["tool", PartStatus.Done], ["user", PartStatus.Done], ["report", PartStatus.Failed], ["text", null]]);
  });
});
