import { describe, expect, test } from "bun:test";

import { createQueryClient, keys } from "@agent-harness/app/client/Query";
import { syncLiveContext, liveContext, contextWindowOfSession, harnessContextWindowOf, harnessModelFor, runtimeContextWindowOf, shownContextWindow } from "@agent-harness/app/features/chat/ContextWindow";
import type { HarnessWindowList, HarnessWindowModel } from "@agent-harness/app/features/chat/ContextWindow";
import type { HarnessLimitMetadata } from "@agent-harness/app/features/models/Limits";

const source = (modelId: string, field: string) => ({ kind: "descriptor", field, modelId, retrievedAt: "2026-12-20T00:00:00.000Z", scope: "installed_model" });
const limit = (modelId: string, field: string, value: number) => ({ value, source: source(modelId, field) });
const model = (id: string, isDefault: boolean, values?: { readonly context?: number; readonly prompt?: number }): HarnessWindowModel => ({
  id,
  isDefault,
  ...(values === undefined ? {} : { limits: limitsFor(id, values) }),
});
function limitsFor(id: string, values: { readonly context?: number; readonly prompt?: number }): HarnessLimitMetadata {
  return {
    ...(values.context === undefined ? {} : { contextTokens: limit(id, "max_context_tokens", values.context) }),
    ...(values.prompt === undefined ? {} : { maxPromptTokens: limit(id, "max_prompt_tokens", values.prompt) }),
  };
}

describe("harnessContextWindowOf", () => {
  test.each([
    ["uses the full prompt ceiling", { prompt: 1_000_000 }, 1_000_000],
    ["preserves the published count", { prompt: 922_001 }, 922_001],
    ["small published limits stay exact", { prompt: 2_000 }, 2_000],
    ["falls back to the context window", { context: 200_000 }, 200_000],
    ["prompt wins over the context window", { context: 1_048_576, prompt: 922_000 }, 922_000],
  ] as const)("%s", (_name, values, expected) => {
    expect(harnessContextWindowOf(model("exact", true, values))).toBe(expected);
  });

  test.each([
    ["no model", undefined],
    ["no limits", model("exact", true)],
    ["metadata for another identity", { id: "exact", isDefault: true, limits: limitsFor("other", { prompt: 100_000 }) }],
  ])("%s stays unknown", (_name, input) => {
    expect(harnessContextWindowOf(input)).toBeNull();
  });
});

describe("harnessModelFor", () => {
  const lists: readonly HarnessWindowList[] = [
    { harnessId: "claude_code", models: [model("opus", false, { prompt: 100_000 }), model("sonnet", true, { prompt: 200_000 })] },
    { harnessId: "codex", models: [model("gpt-a", false, { prompt: 300_000 }), model("gpt-b", false, { prompt: 400_000 })] },
  ];

  test.each([
    ["the named model", "claude_code", "opus", "opus"],
    ["the default model when none is named", "claude_code", "", "sonnet"],
    ["the first listed model when none is default", "codex", "", "gpt-a"],
    ["an unknown name", "claude_code", "missing", undefined],
    ["an unknown harness", "grok", "sonnet", undefined],
  ] as const)("%s", (_name, harness, modelId, expected) => {
    expect(harnessModelFor(lists, harness, modelId)?.id).toBe(expected);
  });
});

describe("the runtime context window", () => {
  const measured = (source: string, windowTokens: number | null, route: string | null) => ({ source, windowTokens, route });
  test.each([
    ["the last request of the selected model route", measured("last_request", 200_000, "codex:gpt-5"), "codex:gpt-5", 200_000],
    ["another route does not match", measured("last_request", 200_000, "codex:gpt-5"), "codex:gpt-4", null],
    ["native harness windows use their session identity when no provider route is reported", { ...measured("last_request", 1_000_000, null), harnessSessionId: "codex-thread-1" }, "codex:gpt-5.6", 1_000_000],
    ["a transcript estimate carries no window", measured("transcript", 200_000, "codex:gpt-5"), "codex:gpt-5", null],
    ["no window was reported", measured("last_request", null, "codex:gpt-5"), "codex:gpt-5", null],
    ["the session selects no model", measured("last_request", 200_000, "codex:gpt-5"), "", null],
    ["no measurement yet", undefined, "codex:gpt-5", null],
  ] as const)("%s", (_name, measure, route, expected) => {
    expect(runtimeContextWindowOf(measure, route)).toBe(expected);
  });

  test("a matching runtime window wins over the published model limit, and a mismatched route keeps the fallback", () => {
    const measure = measured("last_request", 200_000, "codex:gpt-5");
    expect(shownContextWindow(measure, 461_000, "codex:gpt-5")).toBe(200_000);
    expect(shownContextWindow(measure, 461_000, "codex:gpt-4")).toBe(461_000);
    expect(shownContextWindow(measure, null, "codex:gpt-4")).toBeNull();
  });
});

describe("contextWindowOfSession", () => {
  const lists: readonly HarnessWindowList[] = [{ harnessId: "claude_code", models: [model("sonnet", true, { prompt: 1_000_000 })] }];

  test("a provider session keeps the offering's context window", () => {
    expect(contextWindowOfSession({ model: "demo:fast", harness: "", offering: { capabilities: { input: { maxTokens: 200_000 } } }, harnessModels: lists })).toBe(200_000);
  });

  test("a harness session uses the model's full advertised input ceiling", () => {
    expect(contextWindowOfSession({ model: "sonnet", harness: "claude_code", offering: undefined, harnessModels: lists })).toBe(1_000_000);
    expect(contextWindowOfSession({ model: "", harness: "claude_code", offering: undefined, harnessModels: lists })).toBe(1_000_000);
  });

  test("a harness model without published limits stays unknown", () => {
    expect(contextWindowOfSession({ model: "sonnet", harness: "claude_code", offering: undefined, harnessModels: [] })).toBeNull();
  });
});

test.each([
  ["turn", "thread", 79630],
  ["old", "thread", null],
  ["turn", "child", null],
] as const)("live usage for %s / %s updates only its own context", (turnId, harnessSessionId, expected) => {
  const prior = { turnId: "turn", harnessSessionId: "thread", runtime: { status: "pending", reasoning: "medium" }, windowTokens: 258400 };
  const event = { kind: "runtime.updated", harnessSessionId, update: { kind: "usage", used: 79630, window: null } };
  const next = liveContext(prior as never, turnId, event as never);
  if (expected === null) expect(next).toBeNull();
  else expect(next).toMatchObject({ totalTokens: expected, windowTokens: 258400, runtime: { status: "reported" } });
});

test("a live reading supersedes an older request on the composer and inspector keys", async () => {
  const queries = createQueryClient();
  const prior = { turnId: "t", harnessSessionId: "codex", runtime: { status: "reported", reasoning: null }, totalTokens: 10 };
  const composer = keys.sessions.context("s", "timeline");
  const inspector = keys.sessions.context("s", null);
  const other = keys.sessions.context("other", null);
  for (const key of [composer, inspector, other]) queries.setQueryData(key, prior);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = queries.fetchQuery({ queryKey: composer, staleTime: 0, queryFn: async () => { await gate; return prior; } }).catch(() => undefined);
  syncLiveContext(queries, "s", "t", { kind: "runtime.updated", harnessSessionId: "codex", update: { kind: "usage", used: 20, window: 100 } } as never);
  release();
  await slow;
  for (const key of [composer, inspector]) expect(queries.getQueryData(key)).toMatchObject({ totalTokens: 20, windowTokens: 100 });
  expect(queries.getQueryData(other)).toEqual(prior);
  queries.clear();
});
