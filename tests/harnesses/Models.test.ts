import { describe, expect, test } from "bun:test";
import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { HarnessModelCache, HarnessModelSource, harnessModels, type HarnessAvailabilityState, type HarnessModelRow } from "@agent-harness/harnesses";

const A = HarnessAvailability;
const ready = (probeId: number): HarnessAvailabilityState => ({ kind: A.Ready, version: "1.0.0", probeId });
const acpRows: HarnessModelRow[] = [{ id: "grok-4", name: "Grok 4", default: true }];

describe("harnessModels", () => {
  test("account reasoning capabilities survive the model view", () => {
    const reasoning = { supportedEfforts: ["low", "high"], defaultEffort: "high" };
    expect(harnessModels(HarnessId.Codex, ready(1), [{ id: "native", name: "Native", reasoning }]).models[0]?.reasoning).toEqual(reasoning);
  });
  test.each([
    { name: "ready claude_code lists the descriptor rows", id: HarnessId.ClaudeCode, state: ready(1), found: null, source: HarnessModelSource.Descriptor, first: "sonnet", defaults: 1 },
    { name: "ready grok with discovered rows lists them", id: HarnessId.Grok, state: ready(1), found: acpRows, source: HarnessModelSource.Acp, first: "grok-4", defaults: 1 },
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

  test("a stale probe id is not stored and does not replace the newer entry", async () => {
    const d = counting(async () => acpRows);
    const cache = new HarnessModelCache(d.discover);
    await cache.list(HarnessId.Grok, ready(2));
    await cache.list(HarnessId.Grok, ready(1));
    expect(d.calls).toHaveLength(2);
    await cache.list(HarnessId.Grok, ready(2));
    expect(d.calls).toHaveLength(2);
  });

  test.each([
    { name: "returns null", result: async () => null },
    { name: "throws", result: async (): Promise<null> => { throw new Error("acp down"); } },
  ])("discovery that $name falls back to the descriptor list", async ({ result }) => {
    const cache = new HarnessModelCache(counting(result).discover);
    const list = await cache.list(HarnessId.Grok, ready(1));
    expect(list).toMatchObject({ source: HarnessModelSource.Descriptor, models: [] });
  });

  test("a descriptor harness never calls discovery", async () => {
    const d = counting(async () => acpRows);
    const list = await new HarnessModelCache(d.discover).list(HarnessId.ClaudeCode, ready(1));
    expect(d.calls).toHaveLength(0);
    expect(list.models.length).toBeGreaterThan(0);
  });
});
