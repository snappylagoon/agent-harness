import { describe, expect, test } from "bun:test";
import { CodexReader, usageOf } from "@agent-harness/harnesses/codex/Reader";
import { approvalReplyOf, approvalRequestOf } from "@agent-harness/harnesses/codex/Approvals";
import { CodexApprovalRequest, CodexNotification } from "@agent-harness/harnesses/codex/Protocol";
import { ClaudeCodeBinding, CodexBinding, PiBinding } from "@agent-harness/harnesses";
import { Normaliser } from "@agent-harness/agent/harness/cli/Normaliser";
import { shown } from "@agent-harness/core";

function read(method: string, params: Record<string, unknown>, reader = new CodexReader()) {
  return reader.read(method, params);
}

const command = { id: "c1", type: "commandExecution", command: "ls", status: "inProgress" };

test.each([
  {
    name: "Codex",
    binding: new CodexBinding(),
    start: null,
    frame: (index: number, text: string) => ({ method: CodexNotification.AgentMessageDelta, params: { itemId: `item-${index}`, delta: text } }),
  },
  {
    name: "Claude Code",
    binding: new ClaudeCodeBinding(),
    start: { type: "stream_event", event: { type: "message_start", message: { id: "m1" } } },
    frame: (index: number, text: string) => ({ type: "stream_event", event: { type: "content_block_delta", index, delta: { type: "text_delta", text } } }),
  },
  {
    name: "Pi",
    binding: new PiBinding(),
    start: { type: "message_start", message: { role: "assistant", timestamp: 1 } },
    frame: (index: number, text: string) => ({ type: "message_update", message: { role: "assistant", timestamp: 1 }, assistantMessageEvent: { type: "text_delta", contentIndex: index, delta: text } }),
  },
])("$name preserves the text block index across chunks", ({ binding, start, frame }) => {
  const normaliser = new Normaliser({ address: "fixture:model" });
  if (start !== null) normaliser.feed(binding.parse(JSON.stringify(start)));
  const chunks = [[0, "One"], [0, "."], [1, "Two."]] as const;
  const signals = chunks.flatMap(([index, text]) =>
    normaliser.feed(binding.parse(JSON.stringify(frame(index, text)))),
  );
  expect(signals.filter((signal) => signal.signal === "model_delta").map((signal) => signal.delta)).toEqual([
    { kind: "text", index: 0, text: "One" },
    { kind: "text", index: 0, text: "." },
    { kind: "text", index: 1, text: "Two." },
  ]);
});

describe("codex reader: one notification, its events", () => {
  const table: [string, string, Record<string, unknown>, unknown][] = [
    ["thread started is the session", "thread/started", { thread: { id: "thr" } }, [{ type: "init", sessionId: "thr" }]],
    ["a text delta starts the message and streams", "item/agentMessage/delta", { delta: "hi" }, [{ type: "message_start" }, { type: "text_delta", text: "hi" }]],
    ["a reasoning summary delta", "item/reasoning/summaryTextDelta", { delta: "hm" }, [{ type: "message_start" }, { type: "reasoning_delta", text: "hm" }]],
    ["a reasoning text delta", "item/reasoning/textDelta", { delta: "hm" }, [{ type: "message_start" }, { type: "reasoning_delta", text: "hm" }]],
    ["a finished message is a text block", "item/completed", { item: { id: "m", type: "agentMessage", text: "yo" } }, [{ type: "block", part: { kind: "text", text: "yo" } }]],
    ["a finished reasoning is a reasoning block", "item/completed", { item: { id: "r", type: "reasoning", summary: ["a"], content: ["b"] } }, [{ type: "block", part: { kind: "reasoning", text: "a\nb" } }]],
    ["a started command is the tool shell", "item/started", { item: command }, [{ type: "block", part: { kind: "tool_use", toolUseId: "c1", name: "shell", input: { command: "ls" } } }, { type: "message_stop" }]],
    ["a finished command is its result", "item/completed", { item: { ...command, status: "completed", aggregatedOutput: "a b", exitCode: 0 } }, [{ type: "block" }, { type: "message_stop" }, { type: "tool_result", toolUseId: "c1", output: "a b", isError: false }]],
    ["a failed command is an error", "item/completed", { item: { ...command, status: "completed", exitCode: 2 } }, [{ type: "block" }, { type: "message_stop" }, { type: "tool_result", isError: true }]],
    ["a file change is apply_patch", "item/started", { item: { id: "f1", type: "fileChange", changes: [{ path: "a.txt", kind: { type: "add" } }] } }, [{ type: "block", part: { name: "apply_patch", input: { changes: [{ path: "a.txt", kind: "add" }] } } }, { type: "message_stop" }]],
    ["a finished file change carries its diff", "item/completed", { item: { id: "f1", type: "fileChange", status: "completed", changes: [{ path: "a.txt", kind: { type: "update" }, diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new" }] } }, [{ type: "block" }, { type: "message_stop" }, { type: "tool_result", toolUseId: "f1", output: "update a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new", isError: false }]],
    ["a failed file change carries its status, native error and diff", "item/completed", { item: { id: "f1", type: "fileChange", status: "failed", output: "context mismatch", error: { message: "patch does not apply" }, changes: [{ path: "a.txt", kind: { type: "update" }, diff: "--- a/a.txt\n+++ b/a.txt" }] } }, [{ type: "block" }, { type: "message_stop" }, { type: "tool_result", toolUseId: "f1", output: "update a.txt\nstatus: failed\nerror: patch does not apply\noutput: context mismatch\n--- a/a.txt\n+++ b/a.txt", isError: true }]],
    ["our own mcp tool has its plain name", "item/started", { item: { id: "k1", type: "mcpToolCall", server: "agha", tool: "session_search", arguments: { q: 1 } } }, [{ type: "block", part: { name: "session_search", input: { q: 1 } } }, { type: "message_stop" }]],
    ["another server's mcp tool keeps its server", "item/started", { item: { id: "k2", type: "mcpToolCall", server: "other", tool: "t", arguments: {} } }, [{ type: "block", part: { name: "mcp__other__t" } }, { type: "message_stop" }]],
    ["a retried error is kept, not an end", "error", { error: { message: "net" }, willRetry: true }, [{ type: "unrecognised" }]],
    ["a final error is an api error", "error", { error: { message: "no login" }, willRetry: false }, [{ type: "api_error", message: "no login" }]],
    ["a failed turn is an error result", "turn/completed", { turn: { id: "u", status: "failed", error: { message: "boom" } } }, [{ type: "api_error", message: "boom" }, { type: "result", isError: true, kind: "turn_failed" }]],
    ["an interrupted turn has no result of its own", "turn/completed", { turn: { id: "u", status: "interrupted" } }, []],
    ["a completed turn with no message is a result", "turn/completed", { turn: { id: "u", status: "completed" } }, [{ type: "result", isError: false, kind: "completed" }]],
    ["a thread name update is a session title", "thread/name/updated", { threadId: "thr", threadName: "Fix flaky tests" }, [{ type: "session_title", title: "Fix flaky tests" }]],
    ["a quiet notification is dropped", "thread/status/changed", {}, []],
  ];
  for (const [name, method, params, expected] of table) {
    test(name, () => expect(read(method, params)).toMatchObject(expected as never));
  }

  test("an unknown notification is not read (the caller keeps it as unrecognised)", () => {
    expect(read("brand/new", {})).toBeNull();
    expect(new CodexReader().parse('{"method":"brand/new"}')).toMatchObject([{ type: "unrecognised" }]);
  });

  test("a turn: usage is summed, with the cached tokens apart, on the message end", () => {
    const reader = new CodexReader();
    reader.read("item/agentMessage/delta", { delta: "x" });
    reader.read("item/completed", { item: { id: "m", type: "agentMessage", text: "x" } });
    const last = (input: number, cached: number, output: number) => ({ tokenUsage: { last: { inputTokens: input, cachedInputTokens: cached, outputTokens: output } } });
    reader.read("thread/tokenUsage/updated", last(24, 8, 5));
    reader.read("thread/tokenUsage/updated", last(10, 0, 2));
    const events = reader.read("turn/completed", { turn: { id: "u", status: "completed" } });
    expect(events).toMatchObject([
      { type: "message_end", usage: { inputTokens: 26, outputTokens: 7, cacheReadTokens: 8 } },
      { type: "message_stop" },
      { type: "result", text: "x" },
    ]);
  });

  test("three requests: billing adds up their input, the context is the latest request and the reported window", () => {
    const reader = new CodexReader();
    reader.read("thread/started", { thread: { id: "thr_ctx" } });
    reader.read("item/agentMessage/delta", { delta: "x" });
    reader.read("item/completed", { item: { id: "m", type: "agentMessage", text: "x" } });
    let input = 0;
    let cached = 0;
    let output = 0;
    for (let request = 1; request <= 3; request += 1) {
      input += 80_000;
      cached += 20_000;
      output += 1_000;
      const last = { totalTokens: 80_000 + 1_000, inputTokens: 80_000, cachedInputTokens: 20_000, outputTokens: 1_000 };
      reader.read("thread/tokenUsage/updated", { threadId: "thr_ctx", tokenUsage: { last, total: { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, outputTokens: output }, modelContextWindow: 200_000 } });
    }
    const events = reader.read("turn/completed", { turn: { id: "u", status: "completed" } });
    expect(events).toMatchObject([
      {
        type: "message_end",
        usage: { inputTokens: 180_000, cacheReadTokens: 60_000, outputTokens: 3_000 },
        context: { inputTokens: 80_000, windowTokens: 200_000, harnessSessionId: "thr_ctx" },
      },
      { type: "message_stop" },
      { type: "result", text: "x" },
    ]);
  });

  test("a repeated token usage notification bills nothing twice", () => {
    const reader = new CodexReader();
    reader.read("thread/started", { thread: { id: "thr_rep" } });
    reader.read("item/agentMessage/delta", { delta: "x" });
    reader.read("item/completed", { item: { id: "m", type: "agentMessage", text: "x" } });
    const last = { inputTokens: 80_000, cachedInputTokens: 20_000, outputTokens: 1_000 };
    const update = { threadId: "thr_rep", tokenUsage: { last, total: { inputTokens: 80_000, cachedInputTokens: 20_000, outputTokens: 1_000 }, modelContextWindow: 200_000 } };
    reader.read("thread/tokenUsage/updated", update);
    reader.read("thread/tokenUsage/updated", update);
    const events = reader.read("turn/completed", { turn: { id: "u", status: "completed" } });
    expect(events?.[0]).toMatchObject({ type: "message_end", usage: { inputTokens: 60_000, cacheReadTokens: 20_000, outputTokens: 1_000 }, context: { inputTokens: 80_000, windowTokens: 200_000 } });
  });

  test("a repeated last without a total is not billed twice either", () => {
    const reader = new CodexReader();
    reader.read("item/agentMessage/delta", { delta: "x" });
    reader.read("item/completed", { item: { id: "m", type: "agentMessage", text: "x" } });
    const last = { inputTokens: 24, cachedInputTokens: 8, outputTokens: 5 };
    reader.read("thread/tokenUsage/updated", { tokenUsage: { last } });
    reader.read("thread/tokenUsage/updated", { tokenUsage: { last } });
    const events = reader.read("turn/completed", { turn: { id: "u", status: "completed" } });
    expect(events?.[0]).toMatchObject({ type: "message_end", usage: { inputTokens: 16, cacheReadTokens: 8, outputTokens: 5 }, context: { inputTokens: 24, windowTokens: null } });
  });

  test("usage: input minus cached, never negative", () => {
    expect(usageOf({ inputTokens: 5, cachedInputTokens: 9, outputTokens: 1 })).toMatchObject({ inputTokens: 0, cacheReadTokens: 9 });
  });

  test("parallel shell calls are queued so no message_stop interrupts an open call", () => {
    const reader = new CodexReader();
    const cmd = (id: string, text: string) => ({ id, type: "commandExecution", command: text, status: "inProgress" });
    const done = (id: string, output: string) => ({ id, type: "commandExecution", command: "x", status: "completed", aggregatedOutput: output, exitCode: 0 });

    expect(reader.read("item/started", { item: cmd("c1", "ls") })).toMatchObject([
      { type: "block", part: { kind: "tool_use", toolUseId: "c1" } },
      { type: "message_stop" },
    ]);
    expect(reader.read("item/started", { item: cmd("c2", "pwd") })).toEqual([]);
    expect(reader.read("item/started", { item: cmd("c3", "git status") })).toEqual([]);
    expect(reader.read("item/completed", { item: done("c3", "clean") })).toEqual([]);
    expect(reader.read("item/completed", { item: done("c2", "/work") })).toEqual([]);

    const drained = reader.read("item/completed", { item: done("c1", "a.ts") });
    expect(drained).toMatchObject([
      { type: "tool_result", toolUseId: "c1", output: "a.ts", isError: false },
      { type: "block", part: { kind: "tool_use", toolUseId: "c2" } },
      { type: "message_stop" },
      { type: "tool_result", toolUseId: "c2", output: "/work", isError: false },
      { type: "block", part: { kind: "tool_use", toolUseId: "c3" } },
      { type: "message_stop" },
      { type: "tool_result", toolUseId: "c3", output: "clean", isError: false },
    ]);
  });

  test("interleaved commentary deltas while a tool call is open drain after the tool result", () => {
    const reader = new CodexReader();
    expect(reader.read("item/started", { item: command })).toMatchObject([
      { type: "block", part: { kind: "tool_use", toolUseId: "c1" } },
      { type: "message_stop" },
    ]);
    expect(reader.read("item/agentMessage/delta", { delta: "done" })).toEqual([]);
    expect(reader.read("item/completed", { item: { id: "m1", type: "agentMessage", text: "done" } })).toEqual([]);

    const drained = reader.read("item/completed", { item: { ...command, status: "completed", aggregatedOutput: "ok", exitCode: 0 } });
    expect(drained).toMatchObject([
      { type: "tool_result", toolUseId: "c1", output: "ok", isError: false },
      { type: "message_start" },
      { type: "text_delta", text: "done" },
      { type: "block", part: { kind: "text", text: "done" } },
    ]);
  });

  test("file change output deltas accumulate into its result and clear on completion", () => {
    const reader = new CodexReader();
    const patch = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "fileChange",
      status,
      changes: [{ path: "a.txt", kind: { type: "update" } }],
      ...extra,
    });
    expect(reader.read("item/started", { item: patch("f1", "inProgress") })).toMatchObject([
      { type: "block", part: { kind: "tool_use", toolUseId: "f1", name: "apply_patch" } },
      { type: "message_stop" },
    ]);
    expect(reader.read("item/fileChange/outputDelta", { itemId: "f1", delta: "patching " })).toEqual([]);
    expect(reader.read("item/fileChange/outputDelta", { itemId: "f1", delta: "a.txt" })).toEqual([]);
    expect(reader.read("item/completed", { item: patch("f1", "completed", { output: "patching a.txt" }) })).toMatchObject([
      { type: "tool_result", toolUseId: "f1", output: "update a.txt\noutput: patching a.txt", isError: false },
    ]);
    expect(reader.read("item/started", { item: patch("f2", "inProgress") })).toMatchObject([{ type: "block" }, { type: "message_stop" }]);
    expect(reader.read("item/fileChange/outputDelta", { itemId: "f2", delta: "late delta" })).toEqual([]);
    expect(reader.read("turn/completed", { turn: { id: "u", status: "interrupted" } })).toEqual([]);
    expect(reader.read("item/completed", { item: patch("f2", "failed") })).toMatchObject([
      { type: "tool_result", toolUseId: "f2", output: "update a.txt\nstatus: failed", isError: true },
    ]);
  });

  test("a file change result bounds a long diff", () => {
    const diff = `--- a/a.txt\n+++ b/a.txt\n+${"x".repeat(6_000)}`;
    const events = read("item/completed", {
      item: { id: "f1", type: "fileChange", status: "completed", changes: [{ path: "a.txt", kind: { type: "update" }, diff }] },
    });
    const output = (events?.[2] as { output: string }).output;
    expect(output).toBe(`update a.txt\n${shown(diff, 4_000)}`);
    expect(output.length).toBeLessThan(diff.length);
  });
});

describe("codex approvals: request and reply", () => {
  const C = CodexApprovalRequest;
  test("a command is the shell with its command", () => {
    expect(approvalRequestOf(C.CommandExecution, { itemId: "i", command: "rm x" })).toEqual({ toolName: "shell", input: { command: "rm x" }, toolUseId: "i" });
  });
  test("a file change is apply_patch", () => {
    expect(approvalRequestOf(C.FileChange, { itemId: "i", reason: "r" })).toMatchObject({ toolName: "apply_patch", toolUseId: "i" });
  });

  const table: [string, CodexApprovalRequest, boolean, boolean, unknown][] = [
    ["command yes", C.CommandExecution, true, false, { decision: "accept" }],
    ["command no", C.CommandExecution, false, false, { decision: "decline" }],
    ["command canceled", C.CommandExecution, false, true, { decision: "cancel" }],
    ["command yes but canceled", C.CommandExecution, true, true, { decision: "cancel" }],
    ["file change yes", C.FileChange, true, false, { decision: "accept" }],
    ["file change no", C.FileChange, false, false, { decision: "decline" }],
    ["permissions yes grants what was asked, for the turn", C.Permissions, true, false, { permissions: { network: { enabled: true } }, scope: "turn" }],
    ["permissions no grants nothing", C.Permissions, false, false, { permissions: {} }],
    ["permissions canceled grants nothing", C.Permissions, true, true, { permissions: {} }],
  ];
  for (const [name, method, allow, canceled, reply] of table) {
    test(name, () => {
      expect(approvalReplyOf(method, { permissions: { network: { enabled: true } } }, { allow }, canceled)).toEqual(reply as never);
    });
  }
});

describe("codex environment", () => {
  test("the ambient route never copies a model key into the child", () => {
    const keep = { ...process.env };
    process.env.OPENAI_API_KEY = "sk-secret";
    process.env.ANTHROPIC_API_KEY = "sk-ant-secret";
    process.env.CODEX_HOME = "/home/me/.codex";
    try {
      const env = new CodexBinding().environment();
      expect(Object.keys(env)).not.toContain("OPENAI_API_KEY");
      expect(Object.keys(env)).not.toContain("ANTHROPIC_API_KEY");
      expect(env.CODEX_HOME).toBe("/home/me/.codex");
    } finally {
      for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "CODEX_HOME"]) {
        if (keep[key] === undefined) delete process.env[key];
        else process.env[key] = keep[key];
      }
    }
  });
});
