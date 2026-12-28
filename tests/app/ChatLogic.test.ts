import { describe, expect, test } from "bun:test";

import { AiAgentConfigSchema } from "@agent-harness/agent";
import { bashTitle, bashView, contextMeter, contextUsage, contextWindowOf } from "@agent-harness/app/features/chat/Adapter";
import { shownContextWindow } from "@agent-harness/app/features/chat/ContextWindow";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import type { ContextMeasure } from "@agent-harness/app/features/chat/Adapter";
import { toolServerTotals } from "@agent-harness/app/features/settings/Collection";
import { labelsForModel, turnSettings, withChoice } from "@agent-harness/app/features/chat/Settings";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { cacheHitRate } from "@agent-harness/core/generation/Result";
import { formatCacheHit, formatTokens } from "@agent-harness/app/lib/Format";


describe("contextWindowOf", () => {
  test.each([
    [{ capabilities: { input: { maxTokens: 200000 } } }, 200000],
    [{ capabilities: { input: {} } }, null],
    [{ capabilities: { input: { maxTokens: 0 } } }, null],
    [{ capabilities: { input: { maxTokens: "big" } } }, null],
    [{ capabilities: {} }, null],
    [undefined, null],
  ])("%j", (offering, window) => {
    expect(contextWindowOf(offering)).toBe(window);
  });
});

describe("contextUsage", () => {
  test.each([
    [{ inputTokens: 100, outputTokens: 100 }, 1000, 200, 20],
    [{ inputTokens: 900, outputTokens: 400 }, 1000, 1300, 100],
    [{ inputTokens: 120, outputTokens: 40 }, null, 160, null],
  ])("%j against %j", (usage, window, tokens, percent) => {
    expect(contextUsage(usage, window)).toEqual({ tokens, window, percent });
  });
});

describe("turnSettings", () => {
  test("the model of a session is a setting the engine accepts", () => {
    const settings = turnSettings({ model: "bedrock-eu:eu.anthropic.claude-haiku-5-5" });
    expect(AiAgentConfigSchema.parse(settings).generation?.text?.model).toBe("bedrock-eu:eu.anthropic.claude-haiku-5-5");
  });

  test("the reasoning level is a setting the engine accepts, beside the model", () => {
    const settings = turnSettings({ model: "bedrock-eu:eu.anthropic.claude-haiku-5-5", reasoning: "xhigh" });
    expect(AiAgentConfigSchema.parse(settings).generation?.text).toMatchObject({ model: "bedrock-eu:eu.anthropic.claude-haiku-5-5", reasoning: "xhigh" });
  });

  test("a level without a model is still sent (the agent's own model takes it)", () => {
    expect(AiAgentConfigSchema.parse(turnSettings({ reasoning: "low" })).generation?.text?.reasoning).toBe("low");
  });

  test.each([[undefined], [{}], [{ model: "" }], [{ model: "", reasoning: "" }]])("no model nor level of its own: %p sends no settings", (labels) => {
    expect(turnSettings(labels)).toBeUndefined();
  });
});

describe("the labels of a choice", () => {
  test.each([
    [["demo:fast", "high"], { model: "demo:fast", reasoning: "high" }],
    [["demo:fast", ""], { model: "demo:fast" }],
    [["", ""], {}],
    [[null, "high"], { reasoning: "high" }],
  ] as const)("%j", ([model, reasoning], labels) => {
    expect(labelsForModel(model, reasoning)).toEqual(labels);
  });

  test("a choice replaces the two labels and keeps the others", () => {
    expect(withChoice({ team: "x", model: "a", reasoning: "low" }, { model: "b", reasoning: "" })).toEqual({ team: "x", model: "b" });
    expect(withChoice({ team: "x", model: "a" }, { model: "", reasoning: "" })).toEqual({ team: "x" });
  });
});

describe("contextMeter", () => {
  const part = (kind: string, tokens: number, name: string | null = null, costUsd: string | null = null) => ({ kind, name, tokens, estimatedTokens: tokens, costUsd });
  const measure = (totalTokens: number, components: ReturnType<typeof part>[] = [], source: ContextMeasure["source"] = "last_request"): ContextMeasure => ({
    source,
    totalTokens,
    reported: false,
    estimatedTokens: totalTokens,
    outputTokens: null,
    inputCostUsd: null,
    outputCostUsd: null,
    components,
    notRecorded: source === "transcript" ? ["system", "skill", "tool_definition"] : [],
  });

  test.each([
    [100, 1000, 10, "ok"],
    [699, 1000, 70, "warn"],
    [700, 1000, 70, "warn"],
    [900, 1000, 90, "danger"],
    [5000, 1000, 100, "danger"],
    [900, null, null, "ok"],
  ] as const)("%j tokens in a window of %j is %j percent, %s", (tokens, window, percent, tone) => {
    expect(contextMeter(measure(tokens), window)).toMatchObject({ percent, tone });
  });

  test("80k of a reported 200k window is 40%, and another model route keeps the catalogue fallback", () => {
    const data: ContextMeasure = { ...measure(80_000, [part("user", 80_000)]), windowTokens: 200_000, route: "demo:slow" };
    expect(contextMeter(data, shownContextWindow(data, 461_000, "demo:slow"))).toMatchObject({ tokens: 80_000, window: 200_000, percent: 40 });
    expect(contextMeter(data, shownContextWindow(data, 461_000, "demo:fast"))).toMatchObject({ window: 461_000, percent: 17 });
    expect(contextMeter(data, shownContextWindow(data, null, "demo:fast"))).toMatchObject({ window: null, percent: null });
  });

  test("every group of a recorded request is a row, with its share; the named parts sit under it, largest first, and costs add up exactly", () => {
    const meter = contextMeter(
      measure(100, [part("system", 20), part("skill", 10, "style", "0.1"), part("skill", 5, "terse", "0.2"), part("tool_definition", 40, "read", "0.3"), part("user", 25)]),
      1000,
    );
    expect(meter.rows.map((row) => [row.kind, row.tokens, row.percent])).toEqual([
      ["system", 20, 20],
      ["skill", 15, 15],
      ["tool_definition", 40, 40],
      ["user", 25, 25],
      ["assistant", 0, 0],
      ["tool_call", 0, 0],
      ["tool_result", 0, 0],
    ]);
    const skills = meter.rows.find((row) => row.kind === "skill")!;
    expect(skills.parts.map((one) => one.name)).toEqual(["style", "terse"]);
    expect(skills.costUsd).toBe("0.3");
  });

  test("the tool definitions group shows the servers as its parts, with their tool count; without a rollup it shows the tools", () => {
    const tools = [part("tool_definition", 30, "docs___search"), part("tool_definition", 20, "file_read")];
    const byServer = [{ server: "docs", tools: 1, tokens: 30, costUsd: null }, { server: null, tools: 1, tokens: 20, costUsd: null }];
    const parts = (extra: Partial<ContextMeasure>) => contextMeter({ ...measure(50, tools), ...extra }, 1000).rows.find((row) => row.kind === "tool_definition")!.parts.map((one) => [one.name, one.tokens]);
    expect(parts({ byServer })).toEqual([["docs (1)", 30], ["Built-in tools (1)", 20]]);
    expect(parts({})).toEqual([["docs___search", 30], ["file_read", 20]]);
  });

  test("by size puts the largest group first", () => {
    const rows = contextMeter(measure(100, [part("system", 10), part("user", 70), part("assistant", 20)]), 1000, { bySize: true }).rows;
    expect(rows.slice(0, 3).map((row) => row.kind)).toEqual(["user", "assistant", "system"]);
  });

  test("a group with an unpriced part has no cost, never a zero", () => {
    const rows = contextMeter(measure(30, [part("skill", 10, "a", "0.1"), part("skill", 20, "b", null)]), 1000).rows;
    expect(rows.find((row) => row.kind === "skill")!.costUsd).toBeNull();
  });

  test("a stored transcript says the system prompt, the skills and the tool definitions are not recorded, and shows only what it has", () => {
    const rows = contextMeter(measure(30, [part("user", 10), part("assistant", 20)], "transcript"), 1000).rows;
    expect(rows.map((row) => [row.kind, row.notRecorded])).toEqual([["system", true], ["skill", true], ["tool_definition", true], ["user", false], ["assistant", false]]);
  });
});

describe("toolServerTotals", () => {
  test("tools added up per server, largest first, the tools of no server as one row", () => {
    expect(toolServerTotals([{ server: "git", tokens: 10 }, { server: null, tokens: 50 }, { server: "docs", tokens: 30 }, { server: "docs", tokens: 25 }])).toEqual([
      { server: "docs", tools: 2, tokens: 55 },
      { server: null, tools: 1, tokens: 50 },
      { server: "git", tools: 1, tokens: 10 },
    ]);
  });
});

describe("formatTokens", () => {
  test.each([
    [0, "0"],
    [842, "842"],
    [12_400, "12.4k"],
    [200_000, "200k"],
    [1_000, "1k"],
    [1_250_000, "1.3M"],
  ] as const)("%j is %s", (tokens, text) => {
    expect(formatTokens(tokens)).toBe(text);
  });
});

describe("formatCacheHit", () => {
  test.each([
    [{ inputTokens: 120 }, null],
    [{ inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0 }, null],
    [{ inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 80 }, "0%"],
    [{ inputTokens: 120, cacheReadTokens: 80, cacheWriteTokens: 0 }, "40%"],
    [{ inputTokens: 0, cacheReadTokens: 50, cacheWriteTokens: 0 }, "100%"],
  ] as const)("%j is %p", (usage, text) => {
    expect(formatCacheHit(usage)).toBe(text);
  });

  test("agrees with the core formula", () => {
    const usage = { inputTokens: 20, cacheReadTokens: 60, cacheWriteTokens: 20 };
    expect(formatCacheHit(usage)).toBe(`${Math.round(cacheHitRate(usage) * 100)}%`);
  });
});

describe("a shell call in the chat", () => {
  const call = (input: Record<string, unknown>, output: string | null): ToolView => ({ callId: "c", toolUseId: "u", name: "bash", input, status: "succeeded", output, isError: false, askId: undefined, access: "delete", decidedBy: undefined, reason: undefined });
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

  test.each([
    ["an exit code", call({ command: "ls" }, "[exit 0 in 0.1 s]\na\nb"), { exit: 0, timedOut: false, aborted: false, output: "a\nb" }],
    ["a failing exit code", call({ command: "false" }, "[exit 1 in 0.1 s]"), { exit: 1, output: "" }],
    ["a timeout", call({ command: "sleep 9" }, "[timed out after 1.0 s (limit 1 s): the command and what it started were killed; no exit code]\npartial"), { exit: null, timedOut: true, output: "partial" }],
    ["an abort", call({ command: "sleep 9" }, "[aborted after 0.5 s: the turn was cancelled and the command killed]"), { exit: null, aborted: true }],
    ["a refusal that never ran", call({ command: "ls", workdir: "/x" }, "outside_root: nope"), { exit: null, workdir: "/x", output: "outside_root: nope" }],
    ["no output yet", call({ command: "ls" }, null), { exit: null, output: "" }],
  ])("the view of %s", (_name, tool, expected) => {
    expect(bashView(tool)).toMatchObject(expected);
  });

  test("another tool has no shell view, and a long command is cut in the title", () => {
    expect(bashView({ ...call({}, ""), name: "file_read" })).toBeNull();
    expect(bashTitle("x".repeat(200))).toHaveLength(80);
    expect(bashTitle("first\nsecond")).toBe("first");
  });
});

describe("the composer's running flag", () => {
  test("a view that ended is not live, even when its state is unknown", () => {
    const ended = { ...emptyLiveTurn("hi", "t1"), state: TurnStage.Unknown, ended: true };
    expect(viewOfLive(ended, "t1").live).toBe(false);
    expect(viewOfLive({ ...ended, ended: false }, "t1").live).toBe(true);
  });
});

describe("the compaction trigger on the context meter", () => {
  const data = { source: "last_request", totalTokens: 1, reported: true, estimatedTokens: 1, outputTokens: null, inputCostUsd: null, outputCostUsd: null, components: [], notRecorded: [] } as const;

  test.each<[string, number | null, number | null, unknown]>([
    ["inside the window", 150_000, 200_000, { tokens: 150_000, fraction: 0.75 }],
    ["none", null, 200_000, null],
    ["window unknown", 150_000, null, null],
    ["over the shown window", 250_000, 200_000, null],
  ])("%s", (_name, compactionTrigger, window, trigger) => {
    expect(contextMeter({ ...data, compactionTrigger }, window).trigger).toEqual(trigger as never);
  });
});
