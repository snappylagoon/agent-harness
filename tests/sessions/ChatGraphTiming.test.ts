import { describe, expect, test } from "bun:test";

import { MEMORY_TIMING, MemoryExtractOptionsSchema, TurnSummaryOptionsSchema, memoryTimingOf } from "@agent-harness/core";
import { Afterwards, Alongside, FactExtraction, FirstTitle, Title, TurnSummary } from "@agent-harness/agent/default/nodes/Operations";
import { chatGraph } from "@agent-harness/sessions/graphs/Chat";
import { operationGraph } from "@agent-harness/sessions/graphs/Compaction";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";

function hasAfterwardsNode(operations: unknown, kind: typeof FactExtraction | typeof TurnSummary): boolean {
  const graph = chatGraph(SessionConfigSchema.parse({ operations }));
  const afterwards = [...graph.nodes.values()].filter((node): node is Afterwards => node instanceof Afterwards);
  return afterwards.some((node) => (node as unknown as { nodes: unknown[] }).nodes.some((inner) => inner instanceof kind));
}

function hasModelTitleInGraph(operations: unknown): { readonly firstTitle: boolean; readonly modelTitle: boolean } {
  const graph = chatGraph(SessionConfigSchema.parse({ operations }));
  const nodes = [...graph.nodes.values()];
  const firstTitle = nodes.some((node) => node instanceof FirstTitle);
  const modelTitle = nodes.some(
    (node) =>
      node instanceof Title ||
      (node instanceof Alongside && (node as unknown as { nodes: unknown[] }).nodes.some((inner) => inner instanceof Title)),
  );
  return { firstTitle, modelTitle };
}

describe("the chat graph and memory.extract timing", () => {
  test.each([
    ["in_turn", { memory: { enabled: true, options: { timing: "in_turn" } } }, true],
    ["after_turn", { memory: { enabled: true, options: { timing: "after_turn" } } }, false],
    ["unset (after_turn)", { memory: { enabled: true } }, false],
    ["in_turn but disabled", { memory: { enabled: false, options: { timing: "in_turn" } } }, false],
  ] as const)("%s: FactExtraction in the graph is %p", (_name, operations, expected) => {
    expect(hasAfterwardsNode(operations, FactExtraction)).toBe(expected);
  });
});

describe("the chat graph and summaries.turn timing", () => {
  test.each([
    ["in_turn", { summaries: { operations: { turn: { enabled: true, options: { timing: "in_turn" } } } } }, true],
    ["after_turn", { summaries: { operations: { turn: { enabled: true, options: { timing: "after_turn" } } } } }, false],
    ["unset (after_turn)", { summaries: { operations: { turn: { enabled: true } } } }, false],
    ["in_turn but disabled", { summaries: { operations: { turn: { enabled: false, options: { timing: "in_turn" } } } } }, false],
  ] as const)("%s: TurnSummary in the graph is %p", (_name, operations, expected) => {
    expect(hasAfterwardsNode(operations, TurnSummary)).toBe(expected);
  });

  test("operationGraph drops TurnSummary when after_turn and keeps it when in_turn", () => {
    expect(operationGraph(SessionConfigSchema.parse({ operations: { summaries: { operations: { turn: { enabled: true } } } } }))).toBeNull();
    expect(
      operationGraph(
        SessionConfigSchema.parse({ operations: { summaries: { operations: { turn: { enabled: true, options: { timing: "in_turn" } } } } } }),
      ),
    ).not.toBeNull();
  });
});

describe("the chat graph keeps FirstTitle and leaves model title generation to SessionTitleJob", () => {
  test("when title is enabled, FirstTitle is in the graph and no Title model node blocks turn end", () => {
    expect(hasModelTitleInGraph({ title: { enabled: true } })).toEqual({ firstTitle: true, modelTitle: false });
  });

  test("when title is disabled, neither FirstTitle nor Title is in the graph", () => {
    expect(hasModelTitleInGraph({ title: { enabled: false } })).toEqual({ firstTitle: false, modelTitle: false });
  });
});

describe("the timing option", () => {
  test.each(Object.values(MEMORY_TIMING))("both schemas accept %s", (timing) => {
    expect(MemoryExtractOptionsSchema.safeParse({ timing }).success).toBe(true);
    expect(TurnSummaryOptionsSchema.safeParse({ timing }).success).toBe(true);
  });

  test("both schemas refuse another value", () => {
    expect(MemoryExtractOptionsSchema.safeParse({ timing: "later" }).success).toBe(false);
    expect(TurnSummaryOptionsSchema.safeParse({ timing: "later" }).success).toBe(false);
  });

  test("an unset timing reads as after_turn", () => {
    expect(memoryTimingOf({})).toBe(MEMORY_TIMING.AfterTurn);
  });
});
