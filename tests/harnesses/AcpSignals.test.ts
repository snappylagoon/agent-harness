import { describe, expect, test } from "bun:test";
import {
  AcpPermissionOptionKind as OK,
  AcpSessionUpdateKind as U,
  AcpStopReason as S,
  AcpToolCallContentType,
  AcpToolCallStatus,
  AcpToolKind,
  type AcpPermissionOption,
  type AcpStopReason,
  type AcpSessionUpdate,
  type AcpToolCallContent,
} from "../../packages/acp/src";
import { AiApprovalDuration } from "@agent-harness/core/ask/index";
import { AcpTurnSignals, endOfStopReason, outputOfCall, permissionOutcome, toolNameOfKind, usageOfAcpResult } from "@agent-harness/harnesses";

const text = (t: string): AcpSessionUpdate => ({ sessionUpdate: U.AgentMessageChunk, content: { type: "text", text: t } });
const mapper = () => new AcpTurnSignals({ turnId: "t1", address: "grok-test" });
const kinds = (signals: readonly { signal: string }[]) => signals.map((s) => s.signal);

describe("session/update to signals", () => {
  test("text chunks: one model_started, a delta each, one model_finished at the end", () => {
    const m = mapper();
    const out = [...m.update(text("Hel")), ...m.update(text("lo")), ...m.finish(endOfStopReason(S.EndTurn))];
    expect(kinds(out)).toEqual(["model_started", "model_delta", "model_delta", "model_finished", "harness_reported", "harness_end"]);
  });

  test("a call nobody asked about: finished message, tool_started, tool_ended", () => {
    const m = mapper();
    const call = { toolCallId: "c1", title: "Read a.ts", kind: AcpToolKind.Read };
    const out = [
      ...m.update({ sessionUpdate: U.ToolCall, ...call, status: AcpToolCallStatus.Pending }),
      ...m.update({ sessionUpdate: U.ToolCallUpdate, toolCallId: "c1", status: AcpToolCallStatus.InProgress }),
      ...m.update({
        sessionUpdate: U.ToolCallUpdate,
        toolCallId: "c1",
        status: AcpToolCallStatus.Completed,
        content: [{ type: "content", content: { type: "text", text: "file body" } }],
      }),
    ];
    expect(kinds(out)).toEqual(["model_started", "model_finished", "tool_started", "tool_ended"]);
    const ended = out[3] as { outcome: { kind: string } };
    expect(ended.outcome.kind).toBe("completed");
  });

  test("a failed call ends failed", () => {
    const m = mapper();
    const out = [
      ...m.update({ sessionUpdate: U.ToolCall, toolCallId: "c1", title: "x", kind: AcpToolKind.Edit, status: AcpToolCallStatus.InProgress }),
      ...m.update({ sessionUpdate: U.ToolCallUpdate, toolCallId: "c1", status: AcpToolCallStatus.Failed }),
    ];
    expect((out.at(-1) as { outcome: { kind: string } }).outcome.kind).toBe("failed");
  });

  test("a diff entry does not mask error text from rawOutput", () => {
    const diff: AcpToolCallContent[] = [{ type: AcpToolCallContentType.Diff, path: "a.txt", newText: "x" }];
    expect(outputOfCall(diff, undefined)).toBe("changed a.txt");
    expect(outputOfCall(diff, "patch does not apply")).toBe("changed a.txt\npatch does not apply");
    const content: AcpToolCallContent[] = [{ type: AcpToolCallContentType.Content, content: { type: "text", text: "patch does not apply" } }];
    expect(outputOfCall(content, "patch does not apply")).toBe("patch does not apply");

    const m = mapper();
    const out = [
      ...m.update({ sessionUpdate: U.ToolCall, toolCallId: "c1", title: "Edit a.txt", kind: AcpToolKind.Edit, status: AcpToolCallStatus.InProgress }),
      ...m.update({
        sessionUpdate: U.ToolCallUpdate,
        toolCallId: "c1",
        status: AcpToolCallStatus.Failed,
        content: diff,
        rawOutput: "patch does not apply",
      }),
    ];
    const ended = out.at(-1) as { outcome: { kind: string; error?: { message: string } } };
    expect(ended.outcome.kind).toBe("failed");
    expect(ended.outcome.error?.message).toBe("changed a.txt\npatch does not apply");
  });

  test("a call that waits for a person is not started by an in-progress update", () => {
    const m = mapper();
    m.waitsForPerson.add("c1");
    const out = [
      ...m.update({ sessionUpdate: U.ToolCall, toolCallId: "c1", title: "x", kind: AcpToolKind.Execute }),
      ...m.update({ sessionUpdate: U.ToolCallUpdate, toolCallId: "c1", status: AcpToolCallStatus.InProgress }),
    ];
    expect(kinds(out)).not.toContain("tool_started");
  });

  test("an in-progress update arriving before session/request_permission does not start the call early", () => {
    const m = mapper();
    const out = [
      ...m.update({ sessionUpdate: U.ToolCall, toolCallId: "c1", title: "git worktree list", kind: AcpToolKind.Execute, status: AcpToolCallStatus.InProgress }),
    ];
    expect(kinds(out)).toEqual(["model_started", "model_finished"]);
    expect(kinds(out)).not.toContain("tool_started");
  });

  test("finish forwards prompt usage onto model_finished", () => {
    const m = mapper();
    const usage = usageOfAcpResult({
      stopReason: "end_turn",
      usage: { inputTokens: 120, outputTokens: 45, cachedReadTokens: 80, cachedWriteTokens: 10, thoughtTokens: 15 },
    });
    expect(usage).toMatchObject({ inputTokens: 120, outputTokens: 45, cacheReadTokens: 80, cacheWriteTokens: 10, reasoningTokens: 15 });
    const out = [...m.update(text("Done")), ...m.finish(endOfStopReason(S.EndTurn), usage)];
    const finished = out.find((s) => s.signal === "model_finished") as { generation?: { usage?: unknown } } | undefined;
    expect(finished?.generation?.usage).toMatchObject({ inputTokens: 120, outputTokens: 45, cacheReadTokens: 80, cacheWriteTokens: 10, reasoningTokens: 15 });
  });

  test("usageOfAcpResult reads Grok _meta.usage and ignores empty usage", () => {
    expect(
      usageOfAcpResult({ stopReason: "end_turn", _meta: { usage: { inputTokens: 500, outputTokens: 50, cachedReadTokens: 400, cacheCreationTokens: 20 } } }),
    ).toMatchObject({ inputTokens: 500, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 20, reasoningTokens: 0 });
    expect(usageOfAcpResult({ stopReason: "end_turn" })).toBeNull();
  });

  test("a usage update with used and size is the context measurement on model_finished", () => {
    const m = mapper();
    m.harnessSessionId = "session-1";
    const out = [...m.update(text("Done")), ...m.update({ sessionUpdate: U.UsageUpdate, used: 80_000, size: 200_000 }), ...m.finish(endOfStopReason(S.EndTurn))];
    const finished = out.find((s) => s.signal === "model_finished") as { context?: unknown } | undefined;
    expect(finished?.context).toMatchObject({ inputTokens: 80_000, windowTokens: 200_000, route: "grok-test", harnessSessionId: "session-1" });
    expect(Object.fromEntries(m.ignored)).toEqual({});
  });

  test("the ACP model and thought level are session settings", () => {
    const m = mapper();
    expect(m.update({ sessionUpdate: U.ConfigOptionUpdate, configOptions: [
      { category: "model", currentValue: "gemini" }, { id: "thought_level", currentValue: "high" },
    ] })).toMatchObject([{ signal: "runtime", update: { kind: "settings", model: "gemini", reasoning: "high" } }]);
  });

  test("compaction suppresses the summarizer count until completion", () => {
    const m = mapper();
    expect(m.update({ sessionUpdate: U.CompactionUpdate, status: "in_progress" })).toMatchObject([{ update: { kind: "compacting" } }]);
    expect(m.update({ sessionUpdate: U.UsageUpdate, used: 999 })).toEqual([]);
    expect(m.update({ sessionUpdate: U.CompactionUpdate, status: "completed" })).toMatchObject([{ signal: "runtime", update: { kind: "compacted" } }]);
    expect(m.update({ sessionUpdate: U.UsageUpdate, used: 20 })).toMatchObject([{ signal: "runtime", update: { used: 20 } }]);
  });

  test("a failed compaction says so", () => {
    const m = mapper();
    m.update({ sessionUpdate: U.CompactionUpdate, status: "in_progress" });
    expect(m.update({ sessionUpdate: U.CompactionUpdate, status: "failed" })).toMatchObject([{ update: { kind: "compaction_failed" } }]);
  });

  test("a usage update without used gives no signal and is counted", () => {
    const m = mapper();
    expect(m.update({ sessionUpdate: U.Plan, entries: [] })).toEqual([]);
    expect(m.update({ sessionUpdate: U.UsageUpdate })).toEqual([]);
    expect(m.update({ sessionUpdate: U.UsageUpdate })).toEqual([]);
    expect(Object.fromEntries(m.ignored)).toEqual({ plan: 1, usage_update: 2 });
  });

  test("session_info_update with a title emits session_titled and ignores blank titles", () => {
    const m = mapper();
    expect(m.update({ sessionUpdate: U.SessionInfoUpdate, title: "  Fix branch sync  " })).toEqual([
      { signal: "session_titled", title: "Fix branch sync" },
    ]);
    expect(m.update({ sessionUpdate: U.SessionInfoUpdate, title: "   " })).toEqual([]);
    expect(m.update({ sessionUpdate: U.SessionInfoUpdate, title: null })).toEqual([]);
  });
});

describe("stop reason to end", () => {
  test.each<[AcpStopReason, ReturnType<typeof endOfStopReason>["status"]]>([
    [S.EndTurn, "completed"],
    [S.MaxTokens, "exhausted"],
    [S.MaxTurnRequests, "exhausted"],
    [S.Refusal, "failed"],
    [S.Cancelled, "canceled"],
  ])("%s ends %s", (reason, status) => {
    expect(endOfStopReason(reason).status).toBe(status);
  });
});

describe("tool kind names", () => {
  test.each([
    [AcpToolKind.Read, "read"],
    [AcpToolKind.Search, "grep"],
    [AcpToolKind.Edit, "edit"],
    [undefined, "other"],
  ])("%s is %s", (kind, name) => {
    expect(toolNameOfKind(kind)).toBe(name);
  });
});

describe("permission answers", () => {
  const all: AcpPermissionOption[] = [
    { optionId: "aa", name: "Always", kind: OK.AllowAlways },
    { optionId: "ao", name: "Once", kind: OK.AllowOnce },
    { optionId: "ro", name: "No", kind: OK.RejectOnce },
    { optionId: "ra", name: "Never", kind: OK.RejectAlways },
  ];
  const picked = (r: ReturnType<typeof permissionOutcome>) => (r.outcome.outcome === "selected" ? r.outcome.optionId : r.outcome.outcome);
  test.each([
    ["yes picks allow_once", all, true, null, "ao"],
    ["yes for the turn picks allow_always", all, true, AiApprovalDuration.Turn, "aa"],
    ["no picks reject_once", all, false, null, "ro"],
    ["yes with only allow_always falls back to it", [all[0]!], true, null, "aa"],
    ["no with only reject_always falls back to it", [all[3]!], false, null, "ra"],
    ["yes with no allow option is cancelled", [all[2]!], true, null, "cancelled"],
    ["no with no reject option is cancelled", [all[1]!], false, null, "cancelled"],
  ])("%s", (_n, options, approved, duration, expected) => {
    expect(picked(permissionOutcome(options as AcpPermissionOption[], approved as boolean, duration as AiApprovalDuration | null))).toBe(expected);
  });
});
