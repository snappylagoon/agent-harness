import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Afterwards, Alongside, CatalogCheck, FactExtraction, GENERATE, MemoryRecall } from "@agent-harness/agent/default/nodes/index";
import { isFinalAnswer } from "@agent-harness/agent/Authoring";
import { operationSettings, type AiGraph, END, to } from "@agent-harness/agent";
import { MEMORY_TIMING, memoryTimingOf, OPERATIONS } from "@agent-harness/core";
import type { SessionConfig } from "../records/Settings";
import { memoryRecall } from "../SettingsLadder";


function catalogNode(config: SessionConfig): CatalogCheck | null {
  return operationSettings(config.operations, OPERATIONS["catalogue.select"].id).enabled ? new CatalogCheck() : null;
}

function recallNode(config: SessionConfig): MemoryRecall | null {
  const policy = memoryRecall(config);
  return policy.enabled ? new MemoryRecall({ judge: policy.judge, maxItems: policy.maxItems, maxTokens: policy.maxTokens }) : null;
}

/** The node name of the catalogue check and the recall run together. */
export const BEFORE_THE_MODEL = "before_the_model";

/**
 * The nodes that run before the first model call of a turn, prepended where the entry was.
 *
 *   catalogue.select | memory.recall | the graph gets
 *   on               | on            | one Alongside (join) of the catalogue check and the recall
 *   on               | off           | the catalogue check
 *   off              | on            | the recall
 *   off              | off           | nothing
 *
 * The two nodes are independent (the recall reads the host's candidates, the check reads the user message and the
 * toolset), so they run at the same time. Their records land in the order the nodes ran one after the other:
 * the catalogue check first, then the recall.
 */
export function beforeTheModel(graph: AiGraph, config: SessionConfig): AiGraph {
  const catalogue = catalogNode(config);
  const recall = recallNode(config);
  if (catalogue !== null && recall !== null) {
    return graph.prepend(new Alongside([catalogue, recall], { name: BEFORE_THE_MODEL, join: true }));
  }
  const only = catalogue ?? recall;
  return only === null ? graph : graph.prepend(only);
}

export function recalling(graph: AiGraph, config: SessionConfig): AiGraph {
  const node = recallNode(config);
  return node === null ? graph : graph.prepend(node);
}

export function afterTheAnswer(graph: AiGraph, what: { readonly facts: boolean; readonly kinds?: Iterable<string> | null }): AiGraph {
  if (!what.facts) {
    return graph;
  }
  const afterwards = new Afterwards([new FactExtraction({ kinds: what.kinds ?? null })]);
  return graph.replace(GENERATE, "final answer", to(afterwards, { when: isFinalAnswer(), label: "final answer" }), {
    nodes: [afterwards.transitions(to(END.completed))],
  });
}

export function operationGraph(config: SessionConfig): AiGraph | null {
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const factsInTurn = facts.enabled && memoryTimingOf(facts.options) === MEMORY_TIMING.InTurn;
  if (!factsInTurn && !memoryRecall(config).enabled) {
    return null;
  }
  const graph = afterTheAnswer(defaultGraph(), { facts: factsInTurn, kinds: facts.options.kinds });
  return recalling(graph, config).named("agent-kit.operation");
}
