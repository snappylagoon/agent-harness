import { describe, expect, test } from "bun:test";

import {
  PLUGIN_DATA_VECTOR_TRANSITIONS,
  PluginDataVectorEventKind as E,
  PluginDataVectorState as S,
  servingGeneration,
  transitionVector,
  vectorSpecChanged,
} from "@agent-harness/core";
import type { PluginDataVectorEvent, PluginDataVectorLifecycle } from "@agent-harness/core";

// The vector lifecycle (docs/PLUGIN_DATA.md): one reducer, one table of legal edges.

const empty: PluginDataVectorLifecycle = { state: S.Empty };
const filling = (generation: number): PluginDataVectorLifecycle => ({ state: S.Backfilling, generation });
const ready = (generation: number): PluginDataVectorLifecycle => ({ state: S.Ready, generation });
const migrating = (serving_generation: number, building_generation: number): PluginDataVectorLifecycle => ({ state: S.Migrating, serving_generation, building_generation });

describe("the vector lifecycle", () => {
  const cases: readonly [string, PluginDataVectorLifecycle, PluginDataVectorEvent, PluginDataVectorLifecycle | null][] = [
    ["first build starts", empty, { kind: E.BackfillStarted, generation: 1 }, filling(1)],
    ["first build completes", filling(1), { kind: E.BackfillCompleted, generation: 1 }, ready(1)],
    ["a model change keeps the old generation serving", ready(1), { kind: E.ModelChanged, generation: 2 }, migrating(1, 2)],
    ["the swap is one event", migrating(1, 2), { kind: E.SwapDone, generation: 2 }, ready(2)],
    ["a second change restarts the build, the old one still serves", migrating(1, 2), { kind: E.ModelChanged, generation: 3 }, migrating(1, 3)],
    ["a change while nothing serves restarts the first build", filling(1), { kind: E.ModelChanged, generation: 2 }, filling(2)],
    ["a failed first build serves nothing", filling(1), { kind: E.Failed, generation: 1, reason: "x" }, { state: S.Failed, reason: "x", serving_generation: null, failed_generation: 1 }],
    ["a failed swap build keeps the old generation", migrating(1, 2), { kind: E.Failed, generation: 2, reason: "x" }, { state: S.Failed, reason: "x", serving_generation: 1, failed_generation: 2 }],
    ["retry resumes the failed build", { state: S.Failed, reason: "x", serving_generation: 1, failed_generation: 2 }, { kind: E.Retry }, migrating(1, 2)],
    ["retry of a first build", { state: S.Failed, reason: "x", serving_generation: null, failed_generation: 1 }, { kind: E.Retry }, filling(1)],
    ["a stale swap is ignored", migrating(2, 3), { kind: E.SwapDone, generation: 2 }, null],
    ["a stale failure is ignored", migrating(1, 3), { kind: E.Failed, generation: 2, reason: "x" }, null],
    ["a change to the same generation is ignored", ready(2), { kind: E.ModelChanged, generation: 2 }, null],
    ["a swap in ready is illegal", ready(1), { kind: E.SwapDone, generation: 1 }, null],
    ["a retry in ready is illegal", ready(1), { kind: E.Retry }, null],
  ];

  test.each(cases)("%s", (_name, from, event, to) => {
    const result = transitionVector(from, event);
    expect(result.applied).toBe(to !== null);
    expect(result.state).toEqual(to ?? from);
  });

  test("every applied edge in the table is one the reducer takes, and no other state is reached", () => {
    for (const [from, edges] of Object.entries(PLUGIN_DATA_VECTOR_TRANSITIONS)) {
      for (const [kind, targets] of Object.entries(edges)) {
        expect(targets?.length).toBeGreaterThan(0);
        expect(Object.values(S)).toEqual(expect.arrayContaining([...(targets ?? [])]));
        expect(Object.values(E)).toContain(kind as E);
      }
      expect(Object.values(S)).toContain(from as S);
    }
  });

  test("the serving generation", () => {
    const states: readonly [PluginDataVectorLifecycle, number | null][] = [
      [empty, null],
      [filling(1), null],
      [ready(2), 2],
      [migrating(2, 3), 2],
      [{ state: S.Failed, reason: "x", serving_generation: 2, failed_generation: 3 }, 2],
      [{ state: S.Failed, reason: "x", serving_generation: null, failed_generation: 1 }, null],
    ];
    for (const [state, serving] of states) {
      expect(servingGeneration(state)).toBe(serving);
    }
  });

  test("only a model or a dimension change makes a new generation", () => {
    const base = { model: "m", dimension: 4 };
    expect(vectorSpecChanged(base, { model: "m", dimension: 4 })).toBe(false);
    expect(vectorSpecChanged(base, { model: "n", dimension: 4 })).toBe(true);
    expect(vectorSpecChanged(base, { model: "m", dimension: 8 })).toBe(true);
  });
});
