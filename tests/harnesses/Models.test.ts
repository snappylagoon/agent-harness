import { describe, expect, test } from "bun:test";
import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { descriptorOf, parseClaudeModels, HarnessModelCache, HarnessModelSource, harnessModels, type HarnessAvailabilityState, type HarnessModelRow, type HarnessModelTokenLimit } from "@agent-harness/harnesses";
import { toWire } from "@agent-harness/protocol/case/Case";
import { HarnessModel } from "@agent-harness/protocol/methods/Harnesses";

const A = HarnessAvailability;
const ready = (probeId: number): HarnessAvailabilityState => ({ kind: A.Ready, version: "1.0.0", probeId });
const acpRows: HarnessModelRow[] = [{ id: "grok-4", name: "Grok 4", default: true }];

describe("harnessModels", () => {
  const sourced: HarnessModelTokenLimit = { value: 131072, source: { kind: HarnessModelSource.AppServer, field: "fixture.context_window", modelId: "exact-model", retrievedAt: "2026-12-20T00:00:00.000Z", scope: "installed_model", harnessVersion: "1.0.0" } };

  test.each([
    ["known", sourced, sourced],
    ["unknown", undefined, undefined],
    ["invalid value", { ...sourced, value: -1 }, undefined],
    ["wrong identity", { ...sourced, source: { ...sourced.source, modelId: "other-model" } }, undefined],
    ["invalid source date", { ...sourced, source: { ...sourced.source, retrievedAt: "unknown" } }, undefined],
  ] as const)("%s limit metadata stays independently sourced through the view and protocol", (_label, contextTokens, expected) => {
    const model = harnessModels(HarnessId.Codex, ready(1), [{ id: "exact-model", name: "Exact model", limits: { contextTokens, maxOutputTokens: { ...sourced, value: 32768, source: { ...sourced.source, field: "fixture.max_output_tokens" } } } }]).models[0]!;
    expect(model.limits?.contextTokens).toEqual(expected);
    const wire = HarnessModel.parse(toWire(HarnessModel, model));
    expect(wire.limits?.max_output_tokens?.value).toBe(32768);
    expect(wire.limits?.max_prompt_tokens).toBeUndefined();
  });

  test("descriptor rows carry explicit, sourced limits for their advertised identities", () => {
    const models = descriptorOf(HarnessId.ClaudeCode).models;
    const sonnet = models.find(model => model.id === "sonnet")!;
    expect([sonnet.limits?.contextTokens?.value, sonnet.limits?.maxPromptTokens?.value, sonnet.limits?.maxOutputTokens?.value]).toEqual([1000000, 1000000, 128000]);
    expect(sonnet.limits?.contextTokens?.source).toMatchObject({ kind: HarnessModelSource.Descriptor, field: "max_context_tokens", modelId: "sonnet", scope: "installed_model", harnessVersion: "2.1.263" });
    const haiku45 = models.find(model => model.id === "claude-haiku-4-5")!;
    expect([haiku45.limits?.contextTokens?.value, haiku45.limits?.maxOutputTokens?.value]).toEqual([200000, 64000]);
    expect(models.every(model => model.limits?.contextTokens?.value !== undefined && model.limits.maxOutputTokens?.value !== undefined)).toBe(true);
  });

  test("account reasoning capabilities survive the model view", () => {
    const reasoning = { supportedEfforts: ["low", "high"], defaultEffort: "high" };
    expect(harnessModels(HarnessId.Codex, ready(1), [{ id: "native", name: "Native", reasoning }]).models[0]?.reasoning).toEqual(reasoning);
  });
  test.each([
    { name: "ready claude_code with no discovery offers no aliases", id: HarnessId.ClaudeCode, state: ready(1), found: null, source: HarnessModelSource.ClaudeCli, first: undefined, defaults: 0 },
    { name: "ready grok with discovered rows lists them", id: HarnessId.Grok, state: ready(1), found: acpRows, source: HarnessModelSource.Acp, first: "grok-4", defaults: 1 },
    { name: "OpenCode never substitutes descriptor models", id: HarnessId.OpenCode, state: ready(1), found: null, source: HarnessModelSource.Acp, first: undefined, defaults: 0 },
    { name: "ready grok without discovery is empty", id: HarnessId.Grok, state: ready(1), found: null, source: HarnessModelSource.Descriptor, first: undefined, defaults: 0 },
    { name: "ready codex uses account discovery", id: HarnessId.Codex, state: ready(1), found: [{ id: "native", name: "Native", default: true }], source: HarnessModelSource.AppServer, first: "native", defaults: 1 },
    { name: "ready codex never invents fallback models", id: HarnessId.Codex, state: ready(1), found: null, source: HarnessModelSource.Descriptor, first: undefined, defaults: 0 },
    { name: "signed out codex is empty", id: HarnessId.Codex, state: { kind: A.SignedOut, version: "1.0.0", probeId: 2 } as HarnessAvailabilityState, found: null, source: HarnessModelSource.AppServer, first: undefined, defaults: 0 },
    { name: "missing grok is empty and keeps its acp source", id: HarnessId.Grok, state: { kind: A.Missing, installHint: "x", probeId: 3 } as HarnessAvailabilityState, found: acpRows, source: HarnessModelSource.Acp, first: undefined, defaults: 0 },
  ])("$name", ({ id, state, found, source, first, defaults }) => {
    const list = harnessModels(id, state, found);
    expect(list.source).toBe(source);
    expect(list.models[0]?.id).toBe(first);
    expect(list.models.filter((m) => m.isDefault)).toHaveLength(defaults);
    expect(list.probeId).toBe(state.probeId);
  });

  test("a not ready harness answers its state", () => {
    expect(harnessModels(HarnessId.Codex, { kind: A.Outdated, found: "0.1.0", minimum: "0.161.0", probeId: 1 } as HarnessAvailabilityState, null).state).toBe(A.Outdated);
  });
});

describe("HarnessModelCache", () => {
  const counting = (result: () => Promise<readonly HarnessModelRow[] | null>) => {
    const calls: HarnessId[] = [];
    return { calls, discover: (id: HarnessId) => (calls.push(id), result()) };
  };

  test("a second call with the same probe id is a cache hit", async () => {
    const d = counting(async () => acpRows);
    const cache = new HarnessModelCache(d.discover);
    await cache.list(HarnessId.Grok, ready(1));
    const again = await cache.list(HarnessId.Grok, ready(1));
    expect(d.calls).toHaveLength(1);
    expect(again.models[0]?.id).toBe("grok-4");
  });

  test("a new probe id drops the entry", async () => {
    const d = counting(async () => acpRows);
    const cache = new HarnessModelCache(d.discover);
    await cache.list(HarnessId.Grok, ready(1));
    await cache.list(HarnessId.Grok, ready(2));
    expect(d.calls).toHaveLength(2);
  });

  test("a request for a stale probe reads the newest entry without rediscovery", async () => {
    const d = counting(async () => acpRows);
    const cache = new HarnessModelCache(d.discover);
    const newest = await cache.list(HarnessId.Grok, ready(2));
    expect(await cache.list(HarnessId.Grok, ready(1))).toBe(newest);
    await cache.list(HarnessId.Grok, ready(2));
    expect(d.calls).toHaveLength(1);
  });

  test.each([true, false])("stale discovery returns the newest models (older completes first: %p)", async (olderFirst) => {
    const old = Promise.withResolvers<readonly HarnessModelRow[]>();
    const fresh = Promise.withResolvers<readonly HarnessModelRow[]>();
    let count = 0;
    const cache = new HarnessModelCache(() => ++count === 1 ? old.promise : fresh.promise);
    const first = cache.list(HarnessId.Grok, ready(1));
    await Promise.resolve();
    const second = cache.list(HarnessId.Grok, ready(2));
    await Promise.resolve();
    const oldRows = [{ id: "old", name: "Old" }];
    const newRows = [{ id: "new", name: "New" }];
    if (olderFirst) { old.resolve(oldRows); await Promise.resolve(); fresh.resolve(newRows); }
    else { fresh.resolve(newRows); await second; old.resolve(oldRows); }
    expect(await first).toBe(await second);
    expect((await first).models[0]?.id).toBe("new");
  });

  test("concurrent requests for the same probe share discovery", async () => {
    const d = counting(async () => acpRows);
    const cache = new HarnessModelCache(d.discover);
    const lists = await Promise.all([cache.list(HarnessId.Grok, ready(1)), cache.list(HarnessId.Grok, ready(1))]);
    expect(d.calls).toHaveLength(1);
    expect(lists[0]).toBe(lists[1]);
  });

  test.each([
    { name: "returns null", result: async () => null },
    { name: "throws", result: async (): Promise<null> => { throw new Error("acp down"); } },
  ])("discovery that $name falls back to the descriptor list", async ({ result }) => {
    const cache = new HarnessModelCache(counting(result).discover);
    const list = await cache.list(HarnessId.Grok, ready(1));
    expect(list).toMatchObject({ source: HarnessModelSource.Descriptor, models: [] });
  });

  test.each([HarnessId.ClaudeCode, HarnessId.Codex, HarnessId.Antigravity])("%s replaces profile models on refresh", async id => {
    let model = "first";
    const cache = new HarnessModelCache(async () => [{ id: model, name: model }]);
    await cache.list(id, ready(1));
    model = "second";
    expect((await cache.list(id, ready(2))).models.map(row => row.id)).toEqual(["second"]);
  });

  test("Claude initialization only lists advertised choices", () => {
    const response = { subtype: "success", request_id: "models", response: { models: [
      { value: "private", displayName: "Private", supportedEffortLevels: ["high"] }, { value: "" }, null,
    ] } };
    expect(parseClaudeModels(JSON.stringify({ type: "control_response", response }))).toEqual([
      { id: "private", name: "Private", reasoning: { supportedEfforts: ["high"] } },
    ]);
  });
});
