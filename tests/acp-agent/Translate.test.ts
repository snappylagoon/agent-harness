import { describe, expect, it } from "bun:test";
import { AcpContentBlockType, AcpSessionUpdateKind, AcpToolCallStatus, AcpToolKind } from "../../packages/acp/src";
import { newTranslateContext, translateFeedEvent, type FeedEvent } from "../../packages/acp-agent/src";
import { AiAgentEventKind } from "../../packages/agent/src/events/Kinds";
import { AiToolCallState } from "../../packages/agent/src/tools/Call";

const call = (state: string, extra: Record<string, unknown> = {}) => ({ toolUseId: "t1", name: "bash", input: { command: "ls" }, state, ...extra });
const textBlock = (text: string) => ({ type: AcpContentBlockType.Text, text });
const announced = () => ({ ...newTranslateContext("s1"), announced: new Set(["t1"]) });

describe("translateFeedEvent", () => {
  const rows: ReadonlyArray<readonly [string, FeedEvent, boolean, unknown[]]> = [
    ["text delta", { kind: AiAgentEventKind.ModelDelta, delta: { kind: "text", index: 0, text: "hi" } }, false, [{ sessionUpdate: AcpSessionUpdateKind.AgentMessageChunk, content: textBlock("hi") }]],
    ["reasoning delta", { kind: AiAgentEventKind.ModelDelta, delta: { kind: "reasoning", index: 0, text: "hm" } }, false, [{ sessionUpdate: AcpSessionUpdateKind.AgentThoughtChunk, content: textBlock("hm") }]],
    ["empty reasoning delta", { kind: AiAgentEventKind.ModelDelta, delta: { kind: "reasoning", index: 0, text: "" } }, false, []],
    ["tool_use_start delta", { kind: AiAgentEventKind.ModelDelta, delta: { kind: "tool_use_start", index: 0, toolUseId: "t1", name: "bash" } }, false, []],
    ["calls requested", { kind: AiAgentEventKind.ToolCallsRequested, calls: [call(AiToolCallState.Pending)] }, false, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCall, toolCallId: "t1", title: "bash", kind: AcpToolKind.Execute, status: AcpToolCallStatus.Pending, rawInput: { command: "ls" } },
    ]],
    ["calls requested, already announced", { kind: AiAgentEventKind.ToolCallsRequested, calls: [call(AiToolCallState.Pending)] }, true, []],
    ["started, announced", { kind: AiAgentEventKind.ToolStarted, call: call(AiToolCallState.Running) }, true, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: "t1", status: AcpToolCallStatus.InProgress },
    ]],
    ["started, not announced", { kind: AiAgentEventKind.ToolStarted, call: call(AiToolCallState.Running) }, false, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCall, toolCallId: "t1", title: "bash", kind: AcpToolKind.Execute, status: AcpToolCallStatus.InProgress, rawInput: { command: "ls" } },
    ]],
    ["result succeeded", { kind: AiAgentEventKind.ToolResult, call: call(AiToolCallState.Succeeded, { result: { output: "ok" } }) }, true, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: "t1", status: AcpToolCallStatus.Completed, content: [{ type: "content", content: textBlock("ok") }] },
    ]],
    ["result failed", { kind: AiAgentEventKind.ToolResult, call: call(AiToolCallState.Failed, { error: { message: "boom" } }) }, true, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: "t1", status: AcpToolCallStatus.Failed, content: [{ type: "content", content: textBlock("boom") }] },
    ]],
    ["result, unannounced id", { kind: AiAgentEventKind.ToolResult, call: call(AiToolCallState.Succeeded, { result: { output: "ok" } }) }, false, [
      { sessionUpdate: AcpSessionUpdateKind.ToolCall, toolCallId: "t1", title: "bash", kind: AcpToolKind.Execute, status: AcpToolCallStatus.Pending, rawInput: { command: "ls" } },
      { sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: "t1", status: AcpToolCallStatus.Completed, content: [{ type: "content", content: textBlock("ok") }] },
    ]],
    ["hook", { kind: "hook.started" }, false, []],
    ["context.built", { kind: AiAgentEventKind.ContextBuilt }, false, []],
    ["model.requested", { kind: AiAgentEventKind.ModelRequested }, false, []],
    ["graph.entered", { kind: AiAgentEventKind.GraphEntered }, false, []],
  ];
  for (const [name, event, isAnnounced, updates] of rows) {
    it(name, () => {
      expect(translateFeedEvent(event, isAnnounced ? announced() : newTranslateContext("s1")).updates).toEqual(updates as never);
    });
  }

  it("returns a new context and leaves the old one unchanged", () => {
    const ctx = newTranslateContext("s1");
    const next = translateFeedEvent({ kind: AiAgentEventKind.ToolCallsRequested, calls: [call(AiToolCallState.Pending)] }, ctx).ctx;
    expect(ctx.announced.size).toBe(0);
    expect(next.announced.has("t1")).toBe(true);
  });

  it("maps tool names to kinds", () => {
    const kindOf = (name: string) => (translateFeedEvent({ kind: AiAgentEventKind.ToolCallsRequested, calls: [call("pending", { name })] }, newTranslateContext("s")).updates[0] as { kind: string }).kind;
    expect([kindOf("file_read"), kindOf("file_write"), kindOf("grep"), kindOf("http_get"), kindOf("mystery")]).toEqual([
      AcpToolKind.Read,
      AcpToolKind.Edit,
      AcpToolKind.Search,
      AcpToolKind.Fetch,
      AcpToolKind.Other,
    ]);
  });
});
