import { expect, test } from "bun:test";
import { toolLine, toolPresentationOutcome } from "@agent-harness/app/features/chat/Adapter";
import type { ToolStatus, ToolView } from "@agent-harness/app/feed/Reducer";

import { presentationTool } from "./ToolPresentationFixtures";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfLive, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

test.each<[string, Partial<ToolView>, ToolStatus, string | null]>([
  ["nonzero process exit", {}, "failed", "exit 3"],
  ["negative process exit", { output: "[exit -1 in 0.1 s]" }, "failed", "exit -1"],
  ["missing process exit", { output: "[exit none in 0.1 s]" }, "failed", "no exit code"],
  ["timeout", { output: "[timed out after 1.0 s (limit 1 s): the command and what it started were killed; no exit code]" }, "failed", "timed out"],
  ["cancellation", { output: "[aborted after 0.1 s: the turn was cancelled and the command killed]" }, "failed", "cancelled"],
  ["success", { output: "[exit 0 in 0.1 s]" }, "succeeded", null],
  ["transport failure", { status: "failed", output: "[exit 0 in 0.1 s]" }, "failed", null],
  ["generic tool error", { name: "lookup", isError: true }, "failed", null],
  ["generic transport failure", { name: "lookup", status: "failed" }, "failed", null],
  ["denial", { status: "denied" }, "denied", null],
  ["pending ignores stale output", { status: "pending" }, "pending", null],
  ["approval ignores stale output", { status: "awaiting_approval" }, "awaiting_approval", null],
  ["streaming ignores stale output", { status: "running" }, "running", null],
  ["generic output is not shell protocol", { name: "lookup" }, "succeeded", null],
  ["embedded text is not shell protocol", { output: "log\n[exit 3 in 0.1 s]" }, "succeeded", null],
  ["incomplete header", { output: "[exit 3 in" }, "succeeded", null],
  ["CRLF header", { output: "[exit 3 in 0.1 s]\r\nproblem" }, "failed", "exit 3"],
  ["moved to background on steer", { output: "Moved running bash call into background job j_123 because the person sent a new message." }, "succeeded", "moved to background"],
])("presentation: %s", (_label, over, status, detail) => {
  const tool = presentationTool(over);
  expect(toolPresentationOutcome(tool)).toEqual(status === "failed" || detail !== null ? { status, detail } : { status });
  if (status === "failed" && detail !== null) expect(toolLine(tool)).toEqual({ status: detail === "cancelled" ? "warning" : "error", title: `Failed ${tool.name} (${detail})` });
  if (status === "succeeded" && detail === "moved to background") expect(toolLine(tool)).toEqual({ status: undefined, title: `Moved ${tool.name} to background` });
});

test("live and stored completed shell calls retain transport success and present the same failure", () => {
  const tool = presentationTool();
  const call = { ...tool, state: "succeeded", result: { output: tool.output, isError: false } };
  const live = viewOfLive(reduceFeed(emptyLiveTurn("fixture", "turn"), {
    v: 1, c: "fixture", e: { kind: FeedKind.toolResult, seq: 1, turnId: "turn", call },
  }), "turn");
  const stored = viewOfTranscript({
    turn: { id: "turn", state: "final_answer", inputTokens: 0, outputTokens: 0, costUsd: null },
    messages: [{ id: "message", sequence: 1, message: { role: "assistant", content: [{ kind: "tool_use", toolUseId: tool.toolUseId, name: tool.name, input: tool.input }] } }],
    toolCalls: [{ callId: tool.callId, toolUseId: tool.toolUseId, state: "succeeded", call }],
  } as unknown as TranscriptTurn);
  for (const view of [live, stored]) {
    const presented = view.tools[tool.callId]!;
    expect(presented).toMatchObject({ status: "succeeded", isError: false });
    expect(toolPresentationOutcome(presented)).toEqual({ status: "failed", detail: "exit 3" });
  }
});
