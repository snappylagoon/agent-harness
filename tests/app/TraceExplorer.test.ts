import { describe, expect, test } from "bun:test";

import {
  TraceExplorerEventKind,
  TraceExplorerView,
  TraceScopeMode,
  TraceSpanKind,
  buildSpanTree,
  buildTraceSpans,
  cleanModelName,
  flattenVisibleSpans,
  initialExplorerState,
  reduceTraceExplorer,
  timelineBars,
  usageOfData,
} from "@agent-harness/app/features/trace/Explorer";
import type { TraceNode } from "@agent-harness/app/features/trace/Trace";


const makeNode = (
  id: string,
  kind: TraceNode["kind"],
  parentId: string | null,
  at: string,
  data: Record<string, unknown> = {},
  durationMs: number | null = null,
): TraceNode => ({
  id,
  kind,
  parentId,
  sessionId: "s1",
  turnId: kind === "session" ? null : "t1",
  at,
  endedAt: null,
  durationMs,
  title: `${kind}:${id}`,
  data,
  provenance: [{ kind: "plugin", registry: "tools", id, plugin: `p-${kind}`, version: "1.0" }],
});

describe("trace explorer: span merging, tree filtering and state machine", () => {
  test.each([
    ["anthropic:claude-sonnet-4-5", "claude-sonnet-4-5"],
    ["openrouter:anthropic/claude-4.5-sonnet", "claude-4.5-sonnet"],
    ["gpt-5", "gpt-5"],
    [null, null],
  ])("cleanModelName(%p) = %p", (input, want) => {
    expect(cleanModelName(input)).toBe(want);
  });

  test("merges model_request+model_response and tool_call+tool_result while re-parenting children", () => {
    const nodes: TraceNode[] = [
      makeNode("ses", "session", null, "2026-01-01T00:00:00Z", { title: "optimization", usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 10 }, costUsd: "0.272" }, 22112),
      makeNode("trn", "turn", "ses", "2026-01-01T00:00:01Z", { state: "final_answer" }, 22060),
      makeNode("req1", "model_request", "trn", "2026-01-01T00:00:02Z", { step: 1, address: "anthropic:claude-4.5-sonnet", messages: 2, tools: ["infer_schema"] }),
      makeNode("res1", "model_response", "req1", "2026-01-01T00:00:07Z", { step: 1, address: "anthropic:claude-4.5-sonnet", usage: { inputTokens: 10000, outputTokens: 283, cacheReadTokens: 3000, cacheWriteTokens: 0 }, costUsd: "0.05", firstTokenMs: 210, messageId: "m1" }, 5570),
      makeNode("call1", "tool_call", "res1", "2026-01-01T00:00:08Z", { tool: "infer_schema", input: { table: "users" } }),
      makeNode("approval1", "approval", "call1", "2026-01-01T00:00:08Z", { tool: "infer_schema", decision: "approved" }, 12),
      makeNode("tres1", "tool_result", "call1", "2026-01-01T00:00:09Z", { state: "succeeded", output: "ok" }, 670),
    ];

    const spans = buildTraceSpans(nodes);
    expect(spans.map((s) => `${s.id}:${s.kind}:${s.parentId ?? "root"}`)).toEqual([
      "ses:session:root",
      "trn:turn:ses",
      "req1:model:trn",
      "call1:tool:req1",
      "approval1:approval:call1",
    ]);

    const model = spans.find((s) => s.id === "req1")!;
    expect(model.label).toBe("claude-4.5-sonnet");
    expect(model.durationMs).toBe(5570);
    expect(model.firstTokenMs).toBe(210);
    expect(model.costUsd).toBe("0.05");
    expect(model.usage?.totalTokens).toBe(13283);
    expect(model.usage?.promptTokens).toBe(13000);
    expect(model.usage?.cacheReadTokens).toBe(3000);

    const tool = spans.find((s) => s.id === "call1")!;
    expect(tool.kind).toBe(TraceSpanKind.Tool);
    expect(tool.durationMs).toBe(670);
    expect(tool.input).toEqual({ table: "users" });
    expect(tool.output).toBe("ok");

    const tree = buildSpanTree(spans);
    const allRows = flattenVisibleSpans(tree, new Set(), "");
    expect(allRows.map((r) => `${r.depth}:${r.span.id}`)).toEqual([
      "0:ses",
      "1:trn",
      "2:req1",
      "3:call1",
      "4:approval1",
    ]);

    const collapsed = flattenVisibleSpans(tree, new Set(["req1"]), "");
    expect(collapsed.map((r) => r.span.id)).toEqual(["ses", "trn", "req1"]);

    const searched = flattenVisibleSpans(tree, new Set(["req1"]), "infer_schema");
    expect(searched.map((r) => r.span.id)).toContain("call1");
    expect(searched.find((r) => r.span.id === "call1")?.matched).toBe(true);

    const bars = timelineBars(allRows);
    expect(bars.get("ses")?.offsetPct).toBe(0);
    expect((bars.get("call1")?.widthPct ?? 0)).toBeGreaterThan(0);
  });

  test("usageOfData accounts prompt, cached, cache creation, completion and reasoning tokens", () => {
    const usage = usageOfData({
      usage: { inputTokens: 27, outputTokens: 634, cacheReadTokens: 76346, cacheWriteTokens: 63736, reasoningTokens: 120 },
    });
    expect(usage).toEqual({
      totalTokens: 140743,
      promptTokens: 140109,
      inputTokens: 27,
      cacheReadTokens: 76346,
      cacheWriteTokens: 63736,
      completionTokens: 634,
      reasoningTokens: 120,
    });
  });

  test("explorer state reducer transitions exhaustively", () => {
    let state = initialExplorerState("turn:t1");
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.SetView, view: TraceExplorerView.Timeline });
    expect(state.view).toBe(TraceExplorerView.Timeline);
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.SetScope, scope: TraceScopeMode.Turn });
    expect(state.scope).toBe(TraceScopeMode.Turn);
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.SelectSpan, spanId: "req1" });
    expect(state.selectedSpanId).toBe("req1");
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.ToggleCollapse, spanId: "trn" });
    expect(state.collapsedIds.has("trn")).toBe(true);
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.ExpandAll });
    expect(state.collapsedIds.size).toBe(0);
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.CollapseAll, ids: ["ses", "trn"] });
    expect([...state.collapsedIds]).toEqual(["ses", "trn"]);
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.SetQuery, query: "btql" });
    expect(state.query).toBe("btql");
    state = reduceTraceExplorer(state, { kind: TraceExplorerEventKind.ToggleRawJson });
    expect(state.rawJsonOpen).toBe(true);
  });
});
